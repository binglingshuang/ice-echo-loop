//! 数据层：SQLite 建库、幂等迁移、默认偏好与数据目录初始化。
//!
//! 数据根目录默认是 `<appDataDir>`，可在设置里改到别的目录（D-46）：指针文件
//! `<appDataDir>/location.json` 记录自定义位置，读不到或不可写时回退默认目录。
//! 数据库落在 `<root>/echoloop.db`，素材副本目录为 `<root>/media/`，缓存目录为
//! `<root>/cache/`。迁移以 `PRAGMA user_version` 驱动，可重复执行。

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

/// 当前数据库结构版本，写入 `PRAGMA user_version`。
pub const SCHEMA_VERSION: i64 = 5;

/// 自定义数据目录指针文件，固定放在默认应用数据目录下，
/// 这样即使数据搬到别的盘，下次启动也知道去哪儿找。
const LOCATION_FILE: &str = "location.json";

/// 指针文件内容：`{ "dataDir": "D:\\EchoLoopData" }`。
#[derive(Debug, Serialize, Deserialize)]
struct LocationRecord {
    #[serde(rename = "dataDir")]
    data_dir: String,
}

/// 第一个版本的全部表与索引。
const SCHEMA_V1: &str = r#"
CREATE TABLE IF NOT EXISTS media (
    id                TEXT PRIMARY KEY,
    title             TEXT NOT NULL,
    file_name         TEXT NOT NULL,
    path              TEXT NOT NULL UNIQUE,
    source_path       TEXT,
    hash              TEXT,
    type              TEXT NOT NULL CHECK (type IN ('audio', 'video')),
    duration_ms       INTEGER,
    size              INTEGER NOT NULL DEFAULT 0,
    width             INTEGER,
    height            INTEGER,
    added_at          INTEGER NOT NULL,
    last_played_at    INTEGER,
    last_position_ms  INTEGER NOT NULL DEFAULT 0,
    last_cue_index    INTEGER,
    meta_failed       INTEGER NOT NULL DEFAULT 0,
    missing           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS subtitle (
    id          TEXT PRIMARY KEY,
    media_id    TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    path        TEXT NOT NULL,
    format      TEXT NOT NULL,
    encoding    TEXT,
    offset_ms   INTEGER NOT NULL DEFAULT 0,
    line_count  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cue (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    subtitle_id TEXT NOT NULL REFERENCES subtitle(id) ON DELETE CASCADE,
    "index"     INTEGER NOT NULL,
    start_ms    INTEGER NOT NULL,
    end_ms      INTEGER NOT NULL,
    text        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS preference (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cue_subtitle_index ON cue (subtitle_id, "index");
CREATE INDEX IF NOT EXISTS idx_media_last_played ON media (last_played_at);
CREATE INDEX IF NOT EXISTS idx_media_hash ON media (hash);
CREATE INDEX IF NOT EXISTS idx_subtitle_media ON subtitle (media_id);
"#;

/// v2：记录格式兼容性探测结果（`ok` / `maybe` / `no`，NULL 表示尚未探测）。
const SCHEMA_V2: &str = "ALTER TABLE media ADD COLUMN play_status TEXT;";

/// v3：窗口尺寸位置与分栏等界面状态（单行 JSON），与偏好分开存放，
/// 这样「重置全部偏好」不会把窗口位置也抹掉。
const SCHEMA_V3: &str = r#"
CREATE TABLE IF NOT EXISTS window_state (
    id    INTEGER PRIMARY KEY CHECK (id = 1),
    state TEXT NOT NULL
);
"#;

/// v4：素材标签。`tag` 保存标签本身，`media_tag` 保存素材与标签的多对多关系；
/// 名称用 `NOCASE` 去重（对中文无影响，但能避免 `Lesson` / `lesson` 各存一份）。
const SCHEMA_V4: &str = r#"
CREATE TABLE IF NOT EXISTS tag (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media_tag (
    media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    tag_id   TEXT NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    PRIMARY KEY (media_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_media_tag_tag ON media_tag (tag_id);
"#;

/// v5 之一：`tag` 增加 `scope`，区分素材标签与收藏标签。
///
/// SQLite 无法直接改列级唯一约束，只能重建表。名称的唯一性从「全局唯一」
/// 放宽为「同一 scope 内唯一」，这样 `难点` 可以同时是素材标签和收藏标签。
/// 重建期间调用方必须关闭外键（见 `migrate_v5`），否则 `DROP TABLE tag`
/// 会连带清空 `media_tag`。
const SCHEMA_V5_TAG: &str = r#"
CREATE TABLE tag_v5 (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL COLLATE NOCASE,
    scope      TEXT NOT NULL DEFAULT 'media' CHECK (scope IN ('media', 'collection')),
    created_at INTEGER NOT NULL,
    UNIQUE (name, scope)
);

INSERT INTO tag_v5 (id, name, scope, created_at)
    SELECT id, name, 'media', created_at FROM tag;

DROP TABLE tag;
ALTER TABLE tag_v5 RENAME TO tag;
"#;

/// v5 之二：句子收藏。`(subtitle_id, cue_index)` 唯一，保证一句只能收藏一次；
/// 素材与字幕被删除时收藏随外键级联清除。
const SCHEMA_V5_COLLECTION: &str = r#"
CREATE TABLE IF NOT EXISTS collection (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    media_id      TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    subtitle_id   TEXT NOT NULL REFERENCES subtitle(id) ON DELETE CASCADE,
    cue_index     INTEGER NOT NULL,
    start_ms      INTEGER NOT NULL,
    end_ms        INTEGER NOT NULL,
    sentence_text TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    UNIQUE (subtitle_id, cue_index)
);

CREATE TABLE IF NOT EXISTS collection_tag (
    collection_id INTEGER NOT NULL REFERENCES collection(id) ON DELETE CASCADE,
    tag_id        TEXT NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
    PRIMARY KEY (collection_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_collection_created ON collection (created_at);
CREATE INDEX IF NOT EXISTS idx_collection_media ON collection (media_id);
CREATE INDEX IF NOT EXISTS idx_collection_tag_tag ON collection_tag (tag_id);
"#;

/// 首次启动写入的默认偏好（已存在的 key 不覆盖）。
const DEFAULT_PREFERENCES: &[(&str, &str)] = &[
    ("playback.speed", "1.0"),
    ("playback.loop_mode", "none"),
    ("playback.remember_position", "true"),
    ("playback.sentence_gap_ms", "200"),
    ("subtitle.show", "true"),
    ("subtitle.encoding", "auto"),
    ("subtitle.offset_ms", "0"),
    ("subtitle.auto_follow", "true"),
    ("subtitle.font_size", "medium"),
    ("appearance.theme", "system"),
    ("library.filter", "all"),
    ("library.sort", "recent"),
    ("player.subtitle_width", "360"),
];

/// 应用数据目录与数据库连接，作为 Tauri 托管状态。
#[allow(dead_code)] // 命令层（D-03）接入后使用
pub struct Db {
    pub conn: Mutex<Connection>,
    /// 当前生效的数据根目录。
    pub root: PathBuf,
    /// 安装默认的数据目录（`<appDataDir>`），用于「恢复默认」与判断是否自定义。
    pub default_root: PathBuf,
}

#[allow(dead_code)] // 命令层（D-03）接入后使用
impl Db {
    pub fn db_path(&self) -> PathBuf {
        self.root.join("echoloop.db")
    }

    pub fn media_dir(&self) -> PathBuf {
        self.root.join("media")
    }

    /// 是否已切换到自定义目录。
    pub fn is_custom_dir(&self) -> bool {
        !same_path(&self.root, &self.default_root)
    }
}

/// 比较两个路径是否指向同一目录；Windows 下盘符与大小写不敏感，
/// 能规范化就规范化，失败时退回字面比较。
pub fn same_path(a: &Path, b: &Path) -> bool {
    let left = fs::canonicalize(a).unwrap_or_else(|_| a.to_path_buf());
    let right = fs::canonicalize(b).unwrap_or_else(|_| b.to_path_buf());
    if cfg!(windows) {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    } else {
        left == right
    }
}

/// 写一个临时文件确认目录可写；失败即认为该目录不可用。
pub fn probe_writable(dir: &Path) -> io::Result<()> {
    let probe = dir.join(".echoloop-write-test");
    fs::write(&probe, b"echo-loop")?;
    let _ = fs::remove_file(&probe);
    Ok(())
}

/// 读取指针文件里的自定义数据目录；文件缺失或格式非法时返回 `None`。
pub fn read_location(default_root: &Path) -> Option<PathBuf> {
    let raw = fs::read_to_string(default_root.join(LOCATION_FILE)).ok()?;
    let record: LocationRecord = serde_json::from_str(&raw).ok()?;
    let trimmed = record.data_dir.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(PathBuf::from(trimmed))
}

/// 把自定义数据目录写进指针文件（始终写在默认应用数据目录下）。
pub fn save_location(default_root: &Path, target: &Path) -> Result<(), Box<dyn std::error::Error>> {
    fs::create_dir_all(default_root)?;
    let record = LocationRecord {
        data_dir: target.display().to_string(),
    };
    fs::write(
        default_root.join(LOCATION_FILE),
        serde_json::to_string_pretty(&record)?,
    )?;
    Ok(())
}

/// 打开（或创建）数据库并执行迁移。
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&conn)?;
    Ok(conn)
}

/// 幂等迁移：根据 `user_version` 逐版升级。
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let mut version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;

    if version < 1 {
        conn.execute_batch(SCHEMA_V1)?;
        // 逐版推进版本号，避免新库一次写到最新版本而跳过后续迁移。
        conn.pragma_update(None, "user_version", 1)?;
        version = 1;
    }

    if version < 2 {
        conn.execute_batch(SCHEMA_V2)?;
        conn.pragma_update(None, "user_version", 2)?;
        version = 2;
    }

    if version < 3 {
        conn.execute_batch(SCHEMA_V3)?;
        conn.pragma_update(None, "user_version", 3)?;
        version = 3;
    }

    if version < 4 {
        conn.execute_batch(SCHEMA_V4)?;
        conn.pragma_update(None, "user_version", 4)?;
        version = 4;
    }

    if version < 5 {
        migrate_v5(conn)?;
        conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    }

    seed_default_preferences(conn)?;
    Ok(())
}

/// v4 → v5：重建 `tag`（加 `scope`），新建收藏两表。
///
/// 重建表必须在关闭外键的情况下进行，且该 PRAGMA 不能在事务内切换，
/// 所以顺序是「关外键 → 事务内重建并校验 → 提交 → 恢复外键」。
fn migrate_v5(conn: &Connection) -> rusqlite::Result<()> {
    conn.pragma_update(None, "foreign_keys", "OFF")?;

    let result = (|| -> rusqlite::Result<()> {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V5_TAG)?;
        tx.execute_batch(SCHEMA_V5_COLLECTION)?;

        // 重建表最容易在 `media_tag` 上留下断链，提交前先确认没有。
        let broken: i64 =
            tx.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })?;
        if broken > 0 {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                Some(format!("迁移后发现 {broken} 处外键断链")),
            ));
        }

        tx.commit()
    })();

    // 无论成败都要把外键打开，否则后续写入失去保护。
    conn.pragma_update(None, "foreign_keys", "ON")?;
    result
}

fn seed_default_preferences(conn: &Connection) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    {
        let mut stmt =
            tx.prepare("INSERT OR IGNORE INTO preference (key, value) VALUES (?1, ?2)")?;
        for (key, value) in DEFAULT_PREFERENCES {
            stmt.execute([key, value])?;
        }
    }
    tx.commit()
}

/// 重置全部偏好：清空后重新写入默认值，素材库与字幕绑定不受影响。
pub fn reset_preferences(conn: &Connection) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM preference", [])?;
    tx.commit()?;
    seed_default_preferences(conn)
}

/// 判断某个 key 是否是已登记的偏好项（命令层用它拒绝未知写入）。
pub fn is_known_preference(key: &str) -> bool {
    DEFAULT_PREFERENCES.iter().any(|(k, _)| *k == key)
}

// ---------- 窗口状态（D-43） ----------

/// 读取上次关闭时的窗口状态 JSON；没有记录时返回 `None`。
pub fn load_window_state(conn: &Connection) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT state FROM window_state WHERE id = 1", [], |row| {
        row.get(0)
    })
    .optional()
}

/// 写入窗口状态 JSON（单行覆盖）。
pub fn save_window_state(conn: &Connection, state: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO window_state (id, state) VALUES (1, ?1) \
         ON CONFLICT(id) DO UPDATE SET state = excluded.state",
        [state],
    )?;
    Ok(())
}

#[allow(dead_code)] // 命令层（D-03）接入后使用
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 应用启动时调用：确定数据根目录、创建子目录、打开数据库、返回可托管状态。
pub fn init(app: &AppHandle) -> Result<Db, Box<dyn std::error::Error>> {
    let default_root = app.path().app_data_dir()?;
    fs::create_dir_all(&default_root)?;

    // 指针指向的目录可能被删、被移到别的盘或只读，任何一步失败都回退默认目录，
    // 保证应用一定能启动；指针文件保留，接回那块盘后下次启动仍会用它。
    let mut root = default_root.clone();
    if let Some(custom) = read_location(&default_root) {
        if !same_path(&custom, &default_root) {
            match fs::create_dir_all(&custom).and_then(|_| probe_writable(&custom)) {
                Ok(()) => root = custom,
                Err(error) => eprintln!(
                    "[data-dir] 自定义目录不可用，回退默认目录 {}：{error}",
                    custom.display()
                ),
            }
        }
    }

    fs::create_dir_all(root.join("media"))?;
    let cache_dir = root.join("cache");
    fs::create_dir_all(&cache_dir)?;

    // 上次异常退出（进程被杀、系统清理）可能留下 SAF 暂存副本，启动时统一清掉。
    let staging = cache_dir.join("saf-import");
    if staging.exists() {
        if let Err(error) = fs::remove_dir_all(&staging) {
            eprintln!("[staging] 清理上次导入残留失败：{error}");
        }
    }

    let conn = open(&root.join("echoloop.db"))?;

    // 路径自愈：换数据目录、从别的机器恢复备份、或老版本存过绝对路径时，
    // 把 `path` 收敛成相对路径（`media/xxx.ext`），播放链路只认相对路径。
    match heal_paths(&conn, &root) {
        Ok(0) => {}
        Ok(count) => eprintln!("[paths] 已把 {count} 条记录收敛为相对路径"),
        Err(error) => eprintln!("[paths] 路径自愈失败（不影响启动）：{error}"),
    }

    Ok(Db {
        conn: Mutex::new(conn),
        root,
        default_root,
    })
}

/// 把 `media.path` / `subtitle.path` 里可能出现的绝对路径或反斜杠路径收敛成
/// `media/<文件名>`。返回被改写的行数。
pub fn heal_paths(conn: &Connection, root: &Path) -> rusqlite::Result<usize> {
    fn normalize(raw: &str, root: &str) -> Option<String> {
        let slashed = raw.replace('\\', "/");
        if slashed.is_empty() {
            return None;
        }

        // 1) 旧数据目录前缀可直接剥掉
        let prefix = format!(
            "{}/",
            root.trim_end_matches('/').trim_end_matches('\\').replace('\\', "/")
        );
        if let Some(rest) = slashed.strip_prefix(&prefix) {
            if !rest.is_empty() {
                return Some(rest.to_string());
            }
        }

        // 2) 只保留 `media/` 之后的部分（跨机器恢复备份时最常见）
        if let Some(index) = slashed.rfind("/media/") {
            return Some(slashed[index + 1..].to_string());
        }

        // 3) 已经是相对路径，只做了反斜杠替换
        if slashed.starts_with("media/") {
            return Some(slashed);
        }

        None
    }

    let root_text = root.to_string_lossy().to_string();
    let mut changed = 0usize;

    for table in ["media", "subtitle"] {
        let rows: Vec<(String, String)> = {
            let mut stmt = conn.prepare(&format!("SELECT id, path FROM {table}"))?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };

        for (id, path) in rows {
            let Some(fixed) = normalize(&path, &root_text) else {
                continue;
            };
            if fixed == path {
                continue;
            }
            conn.execute(
                &format!("UPDATE {table} SET path = ?2 WHERE id = ?1"),
                rusqlite::params![id, fixed],
            )?;
            changed += 1;
        }
    }

    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn creates_all_tables_and_indexes() {
        let conn = memory_db();
        let mut tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        tables.retain(|name| !name.starts_with("sqlite_"));

        assert_eq!(
            tables,
            vec![
                "collection",
                "collection_tag",
                "cue",
                "media",
                "media_tag",
                "preference",
                "subtitle",
                "tag",
                "window_state"
            ]
        );

        let indexes: Vec<String> = conn
            .prepare(
                "SELECT name FROM sqlite_master \
                 WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name",
            )
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            indexes,
            vec![
                "idx_collection_created",
                "idx_collection_media",
                "idx_collection_tag_tag",
                "idx_cue_subtitle_index",
                "idx_media_hash",
                "idx_media_last_played",
                "idx_media_tag_tag",
                "idx_subtitle_media",
            ]
        );
    }

    #[test]
    fn migration_is_idempotent_and_keeps_existing_values() {
        let conn = memory_db();
        conn.execute(
            "UPDATE preference SET value = '0.75' WHERE key = 'playback.speed'",
            [],
        )
        .unwrap();

        migrate(&conn).unwrap();
        migrate(&conn).unwrap();

        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);

        let speed: String = conn
            .query_row(
                "SELECT value FROM preference WHERE key = 'playback.speed'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(speed, "0.75");
    }

    #[test]
    fn writes_default_preferences() {
        let conn = memory_db();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM preference", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count as usize, DEFAULT_PREFERENCES.len());

        let remember: String = conn
            .query_row(
                "SELECT value FROM preference WHERE key = 'playback.remember_position'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(remember, "true");
    }

    #[test]
    fn upgrades_v1_database_and_keeps_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA_V1).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m1', 'old', 'a.mp4', 'media/a.mp4', 'video', 0)",
            [],
        )
        .unwrap();

        migrate(&conn).unwrap();

        let status: Option<String> = conn
            .query_row("SELECT play_status FROM media WHERE id = 'm1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(status.is_none(), "旧素材应保持未探测状态");
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
    }

    #[test]
    fn upgrades_v4_and_keeps_media_tags() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        for batch in [SCHEMA_V1, SCHEMA_V2, SCHEMA_V3, SCHEMA_V4] {
            conn.execute_batch(batch).unwrap();
        }
        conn.pragma_update(None, "user_version", 4).unwrap();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m1', 'old', 'a.mp4', 'media/a.mp4', 'video', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO tag (id, name, created_at) VALUES ('t1', '难点', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_tag (media_id, tag_id) VALUES ('m1', 't1')",
            [],
        )
        .unwrap();

        migrate(&conn).unwrap();

        let scope: String = conn
            .query_row("SELECT scope FROM tag WHERE id = 't1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(scope, "media", "旧标签应全部落到 media scope");

        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_tag WHERE media_id = 'm1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(links, 1, "重建 tag 表不能丢掉素材关联");

        let broken: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(broken, 0);
    }

    #[test]
    fn tag_name_is_unique_within_scope_only() {
        let conn = memory_db();
        conn.execute(
            "INSERT INTO tag (id, name, scope, created_at) VALUES ('a', '难点', 'media', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO tag (id, name, scope, created_at) VALUES ('b', '难点', 'collection', 1)",
            [],
        )
        .unwrap();
        // 同 scope 同名（大小写不敏感）应被拒绝。
        assert!(conn
            .execute(
                "INSERT INTO tag (id, name, scope, created_at) VALUES ('c', '难点', 'media', 1)",
                [],
            )
            .is_err());
        // scope 只允许两个取值。
        assert!(conn
            .execute(
                "INSERT INTO tag (id, name, scope, created_at) VALUES ('d', 'x', 'other', 1)",
                [],
            )
            .is_err());
    }

    #[test]
    fn collections_cascade_with_media_and_subtitle() {
        let conn = memory_db();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m1', 'a', 'a.mp4', 'media/a.mp4', 'video', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO subtitle (id, media_id, path, format) \
             VALUES ('s1', 'm1', 'media/a.srt', 'srt')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cue (subtitle_id, \"index\", start_ms, end_ms, text) \
             VALUES ('s1', 0, 0, 100, '你好')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO collection (media_id, subtitle_id, cue_index, start_ms, end_ms, sentence_text, created_at) \
             VALUES ('m1', 's1', 0, 0, 100, '你好', 1)",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM media WHERE id = 'm1'", []).unwrap();

        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM collection", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0, "素材删除后收藏应级联清除");
    }

    #[test]
    fn collection_rejects_duplicate_cue() {
        let conn = memory_db();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m1', 'a', 'a.mp4', 'media/a.mp4', 'video', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO subtitle (id, media_id, path, format) \
             VALUES ('s1', 'm1', 'media/a.srt', 'srt')",
            [],
        )
        .unwrap();
        let insert = "INSERT INTO collection \
             (media_id, subtitle_id, cue_index, start_ms, end_ms, sentence_text, created_at) \
             VALUES ('m1', 's1', 0, 0, 100, '你好', 1)";
        conn.execute(insert, []).unwrap();
        assert!(conn.execute(insert, []).is_err(), "同一句只能收藏一次");
    }

    #[test]
    fn reset_preferences_restores_defaults_and_keeps_media() {
        let conn = memory_db();
        conn.execute("INSERT INTO media (id, title, file_name, path, type, added_at) \
                      VALUES ('m1', 'keep', 'a.mp4', 'media/a.mp4', 'video', 0)", [])
            .unwrap();
        conn.execute(
            "UPDATE preference SET value = '0.75' WHERE key = 'playback.speed'",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO preference (key, value) VALUES ('appearance.theme', 'dark') \
             ON CONFLICT(key) DO UPDATE SET value = 'dark'",
            [],
        )
        .unwrap();

        reset_preferences(&conn).unwrap();

        let speed: String = conn
            .query_row(
                "SELECT value FROM preference WHERE key = 'playback.speed'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let theme: String = conn
            .query_row(
                "SELECT value FROM preference WHERE key = 'appearance.theme'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(speed, "1.0");
        assert_eq!(theme, "system");

        let media: i64 = conn
            .query_row("SELECT COUNT(*) FROM media WHERE id = 'm1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(media, 1, "重置偏好不应影响素材库");
    }

    #[test]
    fn window_state_round_trip_and_survives_pref_reset() {
        let conn = memory_db();
        assert!(load_window_state(&conn).unwrap().is_none());

        save_window_state(&conn, r#"{"x":10,"y":20,"width":1280,"height":800}"#).unwrap();
        save_window_state(&conn, r#"{"x":30,"y":40,"width":1280,"height":800}"#).unwrap();
        assert_eq!(
            load_window_state(&conn).unwrap().as_deref(),
            Some(r#"{"x":30,"y":40,"width":1280,"height":800}"#)
        );

        // 重置偏好不应清掉窗口位置，两者是不同表。
        reset_preferences(&conn).unwrap();
        assert!(load_window_state(&conn).unwrap().is_some());
    }

    #[test]
    fn location_pointer_round_trip_and_bad_file_fallback() {
        let dir = std::env::temp_dir().join(format!(
            "echoloop-loc-{}-{:?}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();

        // 首次启动没有指针文件，走默认目录。
        assert!(read_location(&dir).is_none());

        let target = dir.join("custom");
        save_location(&dir, &target).unwrap();
        assert_eq!(read_location(&dir).as_deref(), Some(target.as_path()));

        // 指针文件损坏时回退默认目录，不让应用起不来。
        fs::write(dir.join(LOCATION_FILE), "{ broken").unwrap();
        assert!(read_location(&dir).is_none());

        drop(fs::remove_dir_all(&dir));
    }

    #[test]
    fn heals_absolute_and_windows_style_paths() {
        let conn = memory_db();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m1', 'abs', 'a.mp4', '/data/user/0/com.bingl.echo_loop/files/media/a.mp4', 'video', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m2', 'win', 'b.mp4', 'D:\\EchoLoop\\media\\b.mp4', 'video', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m3', 'rel', 'c.mp4', 'media/c.mp4', 'video', 0)",
            [],
        )
        .unwrap();

        let root = PathBuf::from("/data/user/0/com.bingl.echo_loop/files");
        let changed = heal_paths(&conn, &root).unwrap();
        assert_eq!(changed, 2, "只应改写绝对路径与反斜杠路径");

        let read = |id: &str| -> String {
            conn.query_row("SELECT path FROM media WHERE id = ?1", [id], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(read("m1"), "media/a.mp4");
        assert_eq!(read("m2"), "media/b.mp4");
        assert_eq!(read("m3"), "media/c.mp4");

        // 再跑一次不应该有变化（幂等）。
        assert_eq!(heal_paths(&conn, &root).unwrap(), 0);
    }

    #[test]
    fn same_path_ignores_trailing_separator_and_case() {
        let dir = std::env::temp_dir();
        assert!(same_path(&dir, &dir));
        let with_sep = PathBuf::from(format!("{}{}", dir.display(), std::path::MAIN_SEPARATOR));
        assert!(same_path(&dir, &with_sep));
        let upper = PathBuf::from(dir.display().to_string().to_uppercase());
        assert_eq!(same_path(&dir, &upper), cfg!(windows));
    }

    #[test]
    fn cue_cascade_deletes_with_subtitle() {
        let conn = memory_db();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m1', 'lesson', 'abc.mp4', 'media/abc.mp4', 'video', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO subtitle (id, media_id, path, format) \
             VALUES ('s1', 'm1', 'media/abc.srt', 'srt')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cue (subtitle_id, \"index\", start_ms, end_ms, text) \
             VALUES ('s1', 0, 0, 1000, 'hello')",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM subtitle WHERE id = 's1'", [])
            .unwrap();
        let cues: i64 = conn
            .query_row("SELECT COUNT(*) FROM cue", [], |r| r.get(0))
            .unwrap();
        assert_eq!(cues, 0);
    }

    #[test]
    fn media_tag_links_cascade_with_both_sides() {
        let conn = memory_db();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m1', 'lesson', 'abc.mp4', 'media/abc.mp4', 'video', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO tag (id, name, created_at) VALUES ('t1', 'Lesson', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_tag (media_id, tag_id) VALUES ('m1', 't1')",
            [],
        )
        .unwrap();

        // 重名标签（大小写不同）会被唯一约束挡住：NOCASE 只在同名时冲突。
        let dup = conn.execute(
            "INSERT INTO tag (id, name, created_at) VALUES ('t2', 'lesson', 0)",
            [],
        );
        assert!(dup.is_err(), "大小写不同的同名标签不应重复插入");

        conn.execute("DELETE FROM tag WHERE id = 't1'", []).unwrap();
        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_tag", [], |r| r.get(0))
            .unwrap();
        assert_eq!(links, 0, "删除标签应级联清理关联");

        conn.execute(
            "INSERT INTO tag (id, name, created_at) VALUES ('t3', '听力', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_tag (media_id, tag_id) VALUES ('m1', 't3')",
            [],
        )
        .unwrap();
        conn.execute("DELETE FROM media WHERE id = 'm1'", []).unwrap();
        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_tag", [], |r| r.get(0))
            .unwrap();
        assert_eq!(links, 0, "删除素材应级联清理关联");
    }

    /// D-42 性能验收：10 万句的读取 + 序列化耗时。
    /// 用 `cargo test --release -- --ignored --nocapture perf_100k_cues` 手动跑。
    #[test]
    #[ignore = "性能验收用，手动执行"]
    fn perf_100k_cues_query_and_serialize() {
        use std::time::Instant;

        let conn = memory_db();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m1', 'long', 'long.mp4', 'media/long.mp4', 'video', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO subtitle (id, media_id, path, format, line_count) \
             VALUES ('s1', 'm1', 'media/long.srt', 'srt', 100000)",
            [],
        )
        .unwrap();

        let insert_start = Instant::now();
        let tx = conn.unchecked_transaction().unwrap();
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO cue (subtitle_id, \"index\", start_ms, end_ms, text) \
                     VALUES ('s1', ?1, ?2, ?3, ?4)",
                )
                .unwrap();
            for i in 0..100_000i64 {
                stmt.execute(rusqlite::params![
                    i,
                    i * 3_000,
                    i * 3_000 + 2_600,
                    "这是用于性能验收的一句中文字幕，长度接近真实素材的常规句长。"
                ])
                .unwrap();
            }
        }
        tx.commit().unwrap();
        let insert = insert_start.elapsed();

        let query_start = Instant::now();
        let mut stmt = conn
            .prepare(
                "SELECT c.\"index\", c.start_ms, c.end_ms, c.text FROM cue c \
                 JOIN subtitle s ON s.id = c.subtitle_id \
                 WHERE s.media_id = ?1 ORDER BY c.\"index\"",
            )
            .unwrap();
        let rows: Vec<(i64, i64, i64, String)> = stmt
            .query_map(["m1"], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let query = query_start.elapsed();

        let encode_start = Instant::now();
        let json = serde_json::to_string(&rows).unwrap();
        let encode = encode_start.elapsed();

        println!(
            "10 万句：写入 {:?} / 读取 {:?} / 序列化 {:?} / JSON {:.1} MB",
            insert,
            query,
            encode,
            json.len() as f64 / 1024.0 / 1024.0
        );

        assert_eq!(rows.len(), 100_000);
        assert!(
            query.as_millis() < 1_000,
            "10 万句读取应远低于 1 秒，实际 {:?}",
            query
        );
    }
}