//! Tauri 命令层。命令按 `media_* / subtitle_* / pref_* / fs_*` 分组，
//! 统一返回 `Result<T, AppError>`；数据库访问集中在这里，前端不直连 SQL。

use crate::db::{self, Db};
use crate::error::AppError;
use crate::models::{
    AppPaths, CollectionRow, CollectionSource, CollectionTagCount, CollectionTagRef, CueRow,
    MediaCounts, MediaRow, StorageInfo, SubtitleLoadResult, SubtitleRow, TagRow, ToggleResult,
};
use crate::subtitle;
use rusqlite::{Connection, OptionalExtension};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;
use xxhash_rust::xxh3::Xxh3;

fn with_conn<T>(
    db: &Db,
    f: impl FnOnce(&Connection) -> Result<T, AppError>,
) -> Result<T, AppError> {
    let guard = db
        .conn
        .lock()
        .map_err(|_| AppError::new("db_locked", "数据库连接不可用"))?;
    f(&guard)
}

fn map_media(row: &rusqlite::Row<'_>) -> rusqlite::Result<MediaRow> {
    Ok(MediaRow {
        id: row.get("id")?,
        title: row.get("title")?,
        file_name: row.get("file_name")?,
        path: row.get("path")?,
        source_path: row.get("source_path")?,
        hash: row.get("hash")?,
        kind: row.get("type")?,
        duration_ms: row.get("duration_ms")?,
        size: row.get("size")?,
        width: row.get("width")?,
        height: row.get("height")?,
        added_at: row.get("added_at")?,
        last_played_at: row.get("last_played_at")?,
        last_position_ms: row.get("last_position_ms")?,
        last_cue_index: row.get("last_cue_index")?,
        meta_failed: row.get::<_, i64>("meta_failed")? != 0,
        missing: row.get::<_, i64>("missing")? != 0,
        play_status: row.get("play_status")?,
        subtitle_id: row.get("subtitle_id")?,
        subtitle_line_count: row.get("subtitle_line_count")?,
        tags: Vec::new(),
    })
}

const MEDIA_SELECT: &str = "SELECT m.id, m.title, m.file_name, m.path, m.source_path, m.hash, \
     m.type, m.duration_ms, m.size, m.width, m.height, m.added_at, m.last_played_at, \
     m.last_position_ms, m.last_cue_index, m.meta_failed, m.missing, m.play_status, \
     s.id AS subtitle_id, s.line_count AS subtitle_line_count \
     FROM media m LEFT JOIN subtitle s ON s.media_id = m.id";

/// 一次性读出全部素材-标签关系，回填到行上。
/// 比在 `MEDIA_SELECT` 里 GROUP_CONCAT 更直观，也避免列表查询被标签数量放大。
fn attach_tags(conn: &Connection, rows: &mut [MediaRow]) -> rusqlite::Result<()> {
    if rows.is_empty() {
        return Ok(());
    }

    let mut stmt = conn.prepare(
        "SELECT mt.media_id, t.name FROM media_tag mt \
         JOIN tag t ON t.id = mt.tag_id \
         ORDER BY t.name COLLATE NOCASE",
    )?;
    let pairs = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut grouped: HashMap<String, Vec<String>> = HashMap::new();
    for (media_id, name) in pairs {
        grouped.entry(media_id).or_default().push(name);
    }
    for row in rows.iter_mut() {
        if let Some(tags) = grouped.remove(&row.id) {
            row.tags = tags;
        }
    }
    Ok(())
}

// ---------- media ----------

#[tauri::command]
pub fn media_list(db: State<'_, Db>) -> Result<Vec<MediaRow>, AppError> {
    with_conn(&db, |conn| {
        // 每次读列表前校验一次副本，删除或篡改副本后刷新即可看到「文件缺失」。
        refresh_missing(conn, &db.root)?;
        let mut stmt = conn.prepare(&format!("{MEDIA_SELECT} ORDER BY m.added_at DESC"))?;
        let mut rows = stmt
            .query_map([], map_media)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        attach_tags(conn, &mut rows)?;
        Ok(rows)
    })
}

#[tauri::command]
pub fn media_get(db: State<'_, Db>, id: String) -> Result<MediaRow, AppError> {
    with_conn(&db, |conn| {
        let mut row = conn
            .query_row(&format!("{MEDIA_SELECT} WHERE m.id = ?1"), [&id], map_media)
            .optional()?
            .ok_or_else(|| AppError::not_found("素材不存在"))?;
        attach_tags(conn, std::slice::from_mut(&mut row))?;
        Ok(row)
    })
}

#[tauri::command]
pub fn media_set_meta(
    db: State<'_, Db>,
    id: String,
    duration_ms: Option<i64>,
    width: Option<i64>,
    height: Option<i64>,
    meta_failed: bool,
) -> Result<(), AppError> {
    with_conn(&db, |conn| {
        let changed = conn.execute(
            "UPDATE media SET duration_ms = ?2, width = ?3, height = ?4, meta_failed = ?5 \
             WHERE id = ?1",
            rusqlite::params![id, duration_ms, width, height, i64::from(meta_failed)],
        )?;
        if changed == 0 {
            return Err(AppError::not_found("素材不存在"));
        }
        Ok(())
    })
}

/// 记录格式兼容性探测结果：`ok` / `maybe` / `no`。前端用 `canPlayType`
/// 做首次判定，播放时真实 `error` 事件若判定为解码或容器不支持，再写 `no`。
#[tauri::command]
pub fn media_set_play_status(
    db: State<'_, Db>,
    id: String,
    status: String,
) -> Result<(), AppError> {
    if !matches!(status.as_str(), "ok" | "maybe" | "no") {
        return Err(AppError::invalid(format!("未知的兼容性状态：{status}")));
    }
    with_conn(&db, |conn| {
        let changed = conn.execute(
            "UPDATE media SET play_status = ?2 WHERE id = ?1",
            rusqlite::params![id, status],
        )?;
        if changed == 0 {
            return Err(AppError::not_found("素材不存在"));
        }
        Ok(())
    })
}

/// 用系统默认播放器打开库内副本（WebView 无法解码的格式兜底）。
#[tauri::command]
pub fn media_open_external(
    app: AppHandle,
    db: State<'_, Db>,
    id: String,
) -> Result<(), AppError> {
    let (relative, missing): (String, i64) = with_conn(&db, |conn| {
        conn.query_row(
            "SELECT path, missing FROM media WHERE id = ?1",
            [&id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::not_found("素材不存在"))
    })?;

    let absolute = db.root.join(&relative);
    if missing != 0 || !absolute.is_file() {
        return Err(AppError::not_found("素材副本不存在，请先重新导入"));
    }

    app.opener()
        .open_path(absolute.display().to_string(), None::<&str>)
        .map_err(|error| {
            eprintln!("[open-external] {error}");
            AppError::new("open_failed", "无法用系统播放器打开这个文件")
        })
}

#[tauri::command]
pub fn media_counts(db: State<'_, Db>) -> Result<MediaCounts, AppError> {
    let mut counts = with_conn(&db, |conn| {
        let counts = conn.query_row(
            "SELECT COUNT(*), \
                    COUNT(CASE WHEN last_played_at IS NOT NULL THEN 1 END), \
                    (SELECT COUNT(*) FROM media m2 \
                     WHERE NOT EXISTS (SELECT 1 FROM subtitle s WHERE s.media_id = m2.id)), \
                    COALESCE(SUM(size), 0) \
             FROM media",
            [],
            |row| {
                Ok(MediaCounts {
                    total: row.get(0)?,
                    recent: row.get(1)?,
                    unmatched: row.get(2)?,
                    bytes: row.get(3)?,
                })
            },
        )?;
        Ok(counts)
    })?;

    // 占用按 `media/` 目录实际大小统计（含字幕副本），读不到目录时退回库内合计。
    if let Some(actual) = dir_bytes(&db.media_dir()) {
        counts.bytes = actual;
    }
    Ok(counts)
}

/// 目录内所有文件的实际字节数；目录不存在或读取失败返回 `None`。
fn dir_bytes(dir: &Path) -> Option<i64> {
    let mut total: i64 = 0;
    for entry in fs::read_dir(dir).ok()? {
        let entry = entry.ok()?;
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                total += meta.len() as i64;
            }
        }
    }
    Some(total)
}

#[tauri::command]
pub fn media_rename(db: State<'_, Db>, id: String, title: String) -> Result<(), AppError> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err(AppError::invalid("标题不能为空"));
    }
    if title.chars().count() > 120 {
        return Err(AppError::invalid("标题最多 120 个字"));
    }
    with_conn(&db, |conn| {
        let changed = conn.execute(
            "UPDATE media SET title = ?2 WHERE id = ?1",
            rusqlite::params![id, title],
        )?;
        if changed == 0 {
            return Err(AppError::not_found("素材不存在"));
        }
        Ok(())
    })
}

/// 记录播放进度：`last_position_ms`、当前句序号与最近播放时间。
#[tauri::command]
pub fn media_set_progress(
    db: State<'_, Db>,
    id: String,
    position_ms: i64,
    cue_index: Option<i64>,
) -> Result<(), AppError> {
    let position = position_ms.max(0);
    with_conn(&db, |conn| {
        let changed = conn.execute(
            "UPDATE media SET last_position_ms = ?2, last_cue_index = ?3, last_played_at = ?4 \
             WHERE id = ?1",
            rusqlite::params![id, position, cue_index, db::now_ms()],
        )?;
        if changed == 0 {
            return Err(AppError::not_found("素材不存在"));
        }
        Ok(())
    })
}

// ---------- tag ----------

/// 标签名的清洗规则：去掉首尾空白与开头的 `#`，限制长度，并拒绝路径分隔符
/// （标签会出现在路由里，带 `/` 会让筛选链接失效）。
fn normalize_tag_name(raw: &str) -> Result<String, AppError> {
    let name = raw.trim().trim_start_matches('#').trim();
    if name.chars().count() > 24 {
        return Err(AppError::invalid("标签最多 24 个字"));
    }
    if name.contains('/') || name.contains('\\') {
        return Err(AppError::invalid("标签不能包含斜杠"));
    }
    Ok(name.to_string())
}

/// 清洗一组标签名：去空、大小写不敏感去重、限量。素材与收藏共用同一条规则，
/// 只有上限与提示语不同。
fn clean_tag_names(
    tags: Vec<String>,
    max: usize,
    overflow: &str,
) -> Result<Vec<String>, AppError> {
    let mut cleaned: Vec<String> = Vec::new();
    for raw in tags {
        let name = normalize_tag_name(&raw)?;
        if name.is_empty() {
            continue;
        }
        if cleaned
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&name))
        {
            continue;
        }
        cleaned.push(name);
    }
    if cleaned.len() > max {
        return Err(AppError::invalid(overflow));
    }
    Ok(cleaned)
}

/// 在指定 `scope` 内查或建标签，返回 `(标签 id, 落库时的原始写法)`。
/// 同名标签在两个 scope 下是两条独立记录，互不影响。
fn ensure_tag(
    conn: &Connection,
    name: &str,
    scope: &str,
) -> Result<(String, String), AppError> {
    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT id, name FROM tag WHERE name = ?1 AND scope = ?2",
            rusqlite::params![name, scope],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some(found) = existing {
        return Ok(found);
    }

    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO tag (id, name, scope, created_at) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![id, name, scope, db::now_ms()],
    )?;
    Ok((id, name.to_string()))
}

/// 清理没有任何收藏引用的收藏标签；素材标签不参与，避免动到现有数据。
fn cleanup_orphan_collection_tags(conn: &Connection) -> Result<(), AppError> {
    conn.execute(
        "DELETE FROM tag WHERE scope = 'collection' \
         AND id NOT IN (SELECT tag_id FROM collection_tag)",
        [],
    )?;
    Ok(())
}

/// 全部标签及关联素材数，按名称排序；侧栏与标签选择器共用。
#[tauri::command]
pub fn tag_list(db: State<'_, Db>) -> Result<Vec<TagRow>, AppError> {
    with_conn(&db, |conn| {
        let mut stmt = conn.prepare(
            "SELECT t.id, t.name, COUNT(mt.media_id) FROM tag t \
             LEFT JOIN media_tag mt ON mt.tag_id = t.id \
             WHERE t.scope = 'media' \
             GROUP BY t.id, t.name ORDER BY t.name COLLATE NOCASE",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok(TagRow {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    media_count: row.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })
}

/// 覆盖式设置某个素材的标签：传入完整标签列表，自动创建尚不存在的标签。
/// 返回落库后的标签名（沿用已有标签的原始写法）。
#[tauri::command]
pub fn media_set_tags(
    db: State<'_, Db>,
    id: String,
    tags: Vec<String>,
) -> Result<Vec<String>, AppError> {
    let cleaned = clean_tag_names(tags, 20, "一个素材最多添加 20 个标签")?;

    with_conn(&db, |conn| {
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM media WHERE id = ?1",
            [&id],
            |row| row.get(0),
        )?;
        if exists == 0 {
            return Err(AppError::not_found("素材不存在"));
        }

        let tx = conn.unchecked_transaction()?;
        tx.execute("DELETE FROM media_tag WHERE media_id = ?1", [&id])?;

        let mut stored_names = Vec::new();
        for name in &cleaned {
            let (tag_id, stored) = ensure_tag(&tx, name, "media")?;
            tx.execute(
                "INSERT OR IGNORE INTO media_tag (media_id, tag_id) VALUES (?1, ?2)",
                rusqlite::params![id, tag_id],
            )?;
            stored_names.push(stored);
        }

        tx.commit()?;
        Ok(stored_names)
    })
}

/// 删除标签本身：`media_tag` 由外键级联清理，素材与副本不受影响。
#[tauri::command]
pub fn tag_delete(db: State<'_, Db>, id: String) -> Result<(), AppError> {
    with_conn(&db, |conn| {
        let changed = conn.execute(
            "DELETE FROM tag WHERE id = ?1 AND scope = 'media'",
            [&id],
        )?;
        if changed == 0 {
            // 收藏标签没有管理入口，命中这里多半是误传了收藏侧的 id。
            let is_collection: i64 = conn.query_row(
                "SELECT COUNT(*) FROM tag WHERE id = ?1",
                [&id],
                |row| row.get(0),
            )?;
            return Err(if is_collection > 0 {
                AppError::invalid("收藏标签不能从这里删除")
            } else {
                AppError::not_found("标签不存在")
            });
        }
        Ok(())
    })
}

// ---------- collection ----------

/// 一条收藏最多挂几个标签。句子级标签宜少，过多会挡住宿主内容。
const COLLECTION_TAG_LIMIT: usize = 5;

/// 收藏 / 取消收藏的共用实现，拆出来是为了能脱离 Tauri State 直接测。
///
/// 句子的时间与文本一律按 `(subtitle_id, cue_index)` 回查 `cue`，不接受前端传值。
fn toggle_collection(
    conn: &Connection,
    subtitle_id: &str,
    cue_index: i64,
    tags: Vec<String>,
) -> Result<ToggleResult, AppError> {
    let cue: Option<(i64, i64, String, String)> = conn
        .query_row(
            "SELECT c.start_ms, c.end_ms, c.text, s.media_id \
             FROM cue c JOIN subtitle s ON s.id = c.subtitle_id \
             WHERE c.subtitle_id = ?1 AND c.\"index\" = ?2",
            rusqlite::params![subtitle_id, cue_index],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some((start_ms, end_ms, text, media_id)) = cue else {
        return Err(AppError::not_found("句子不存在"));
    };

    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM collection WHERE subtitle_id = ?1 AND cue_index = ?2",
            rusqlite::params![subtitle_id, cue_index],
            |row| row.get(0),
        )
        .optional()?;

    if let Some(id) = existing {
        let tx = conn.unchecked_transaction()?;
        tx.execute("DELETE FROM collection WHERE id = ?1", [id])?;
        cleanup_orphan_collection_tags(&tx)?;
        tx.commit()?;
        return Ok(ToggleResult {
            collected: false,
            id: Some(id),
        });
    }

    // 先校验标签，避免标签非法时报了错却已经写进收藏。
    let cleaned = clean_tag_names(tags, COLLECTION_TAG_LIMIT, "一条收藏最多 5 个标签")?;

    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO collection \
         (media_id, subtitle_id, cue_index, start_ms, end_ms, sentence_text, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![
            media_id,
            subtitle_id,
            cue_index,
            start_ms,
            end_ms,
            text,
            db::now_ms()
        ],
    )?;
    let id = tx.last_insert_rowid();

    for name in &cleaned {
        let (tag_id, _) = ensure_tag(&tx, name, "collection")?;
        tx.execute(
            "INSERT OR IGNORE INTO collection_tag (collection_id, tag_id) VALUES (?1, ?2)",
            rusqlite::params![id, tag_id],
        )?;
    }
    tx.commit()?;

    Ok(ToggleResult {
        collected: true,
        id: Some(id),
    })
}

/// 某条字幕下已收藏的句序号，播放页初始化星标用。
fn collected_cue_indices(conn: &Connection, subtitle_id: &str) -> Result<Vec<i64>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT cue_index FROM collection WHERE subtitle_id = ?1 ORDER BY cue_index",
    )?;
    let rows = stmt
        .query_map([subtitle_id], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// 收藏 / 取消收藏某一句（幂等切换）。
#[tauri::command]
pub fn collection_toggle(
    db: State<'_, Db>,
    subtitle_id: String,
    cue_index: i64,
    tags: Vec<String>,
) -> Result<ToggleResult, AppError> {
    with_conn(&db, |conn| {
        toggle_collection(conn, &subtitle_id, cue_index, tags)
    })
}

/// 该字幕下已收藏的句序号集合。
#[tauri::command]
pub fn collection_collected_cues(
    db: State<'_, Db>,
    subtitle_id: String,
) -> Result<Vec<i64>, AppError> {
    with_conn(&db, |conn| collected_cue_indices(conn, &subtitle_id))
}

/// 收藏列表：一条 SQL 取主表 + 素材 + 标签，标签在 Rust 侧按行归并，
/// 避免「1000 条收藏 = 1000 次查标签」。排序固定为收藏时间倒序，
/// 时间相同按 id 倒序，保证结果稳定。
fn list_collections(
    conn: &Connection,
    source_media_id: Option<&str>,
    tag_id: Option<&str>,
) -> Result<Vec<CollectionRow>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.media_id, c.subtitle_id, c.cue_index, c.start_ms, c.end_ms, \
                c.sentence_text, c.created_at, m.file_name, m.title, t.id, t.name \
         FROM collection c \
         JOIN media m ON m.id = c.media_id \
         LEFT JOIN collection_tag ct ON ct.collection_id = c.id \
         LEFT JOIN tag t ON t.id = ct.tag_id \
         WHERE (?1 IS NULL OR c.media_id = ?1) \
           AND (?2 IS NULL OR EXISTS ( \
                 SELECT 1 FROM collection_tag x \
                 WHERE x.collection_id = c.id AND x.tag_id = ?2)) \
         ORDER BY c.created_at DESC, c.id DESC, t.name COLLATE NOCASE",
    )?;

    let mut rows = stmt.query(rusqlite::params![source_media_id, tag_id])?;
    let mut out: Vec<CollectionRow> = Vec::new();
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;

        if out.last().map(|last| last.id) != Some(id) {
            out.push(CollectionRow {
                id,
                media_id: row.get(1)?,
                subtitle_id: row.get(2)?,
                cue_index: row.get(3)?,
                start_ms: row.get(4)?,
                end_ms: row.get(5)?,
                sentence_text: row.get(6)?,
                created_at: row.get(7)?,
                media_file_name: row.get(8)?,
                media_title: row.get(9)?,
                tags: Vec::new(),
            });
        }

        let tag: Option<(String, String)> = match (row.get(10)?, row.get(11)?) {
            (Some(tag_id), Some(name)) => Some((tag_id, name)),
            _ => None,
        };
        if let (Some((tag_id, name)), Some(last)) = (tag, out.last_mut()) {
            last.tags.push(CollectionTagRef {
                id: tag_id,
                name,
            });
        }
    }

    Ok(out)
}

/// 来源筛选下拉：按文件名排序，带各自的收藏数。
fn collection_source_list(conn: &Connection) -> Result<Vec<CollectionSource>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT c.media_id, m.file_name, m.title, COUNT(*) \
         FROM collection c JOIN media m ON m.id = c.media_id \
         GROUP BY c.media_id, m.file_name, m.title \
         ORDER BY m.file_name COLLATE NOCASE",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(CollectionSource {
                media_id: row.get(0)?,
                file_name: row.get(1)?,
                title: row.get(2)?,
                count: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// 标签筛选下拉：只返回 `collection` scope 且确实被引用的标签。
fn collection_tag_counts(conn: &Connection) -> Result<Vec<CollectionTagCount>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name, COUNT(ct.collection_id) \
         FROM tag t JOIN collection_tag ct ON ct.tag_id = t.id \
         WHERE t.scope = 'collection' \
         GROUP BY t.id, t.name ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(CollectionTagCount {
                id: row.get(0)?,
                name: row.get(1)?,
                count: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn collection_total(conn: &Connection) -> Result<i64, AppError> {
    Ok(conn.query_row("SELECT COUNT(*) FROM collection", [], |row| row.get(0))?)
}

/// 收藏列表，支持按来源、按标签单独或组合筛选。
#[tauri::command]
pub fn collection_list(
    db: State<'_, Db>,
    source_media_id: Option<String>,
    tag_id: Option<String>,
) -> Result<Vec<CollectionRow>, AppError> {
    with_conn(&db, |conn| {
        list_collections(conn, source_media_id.as_deref(), tag_id.as_deref())
    })
}

#[tauri::command]
pub fn collection_sources(db: State<'_, Db>) -> Result<Vec<CollectionSource>, AppError> {
    with_conn(&db, |conn| collection_source_list(conn))
}

#[tauri::command]
pub fn collection_tags(db: State<'_, Db>) -> Result<Vec<CollectionTagCount>, AppError> {
    with_conn(&db, |conn| collection_tag_counts(conn))
}

#[tauri::command]
pub fn collection_count(db: State<'_, Db>) -> Result<i64, AppError> {
    with_conn(&db, |conn| collection_total(conn))
}

/// 覆盖式更新一条收藏的标签：传入的即最终集合，空数组表示清空。
fn update_collection_tags(
    conn: &Connection,
    id: i64,
    tags: Vec<String>,
) -> Result<Vec<CollectionTagRef>, AppError> {
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collection WHERE id = ?1",
        [id],
        |row| row.get(0),
    )?;
    if exists == 0 {
        return Err(AppError::not_found("该收藏已不存在"));
    }

    let cleaned = clean_tag_names(tags, COLLECTION_TAG_LIMIT, "一条收藏最多 5 个标签")?;

    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM collection_tag WHERE collection_id = ?1", [id])?;

    let mut stored = Vec::new();
    for name in &cleaned {
        let (tag_id, name) = ensure_tag(&tx, name, "collection")?;
        tx.execute(
            "INSERT OR IGNORE INTO collection_tag (collection_id, tag_id) VALUES (?1, ?2)",
            rusqlite::params![id, tag_id],
        )?;
        stored.push(CollectionTagRef { id: tag_id, name });
    }

    cleanup_orphan_collection_tags(&tx)?;
    tx.commit()?;
    Ok(stored)
}

/// 批量删除收藏（单条删除也走这里，传一元数组）。返回实际删除条数。
/// 不存在的 id 直接跳过，重复调用不报错。
fn delete_collections(conn: &Connection, ids: Vec<i64>) -> Result<usize, AppError> {
    if ids.is_empty() {
        return Ok(0);
    }

    let tx = conn.unchecked_transaction()?;
    let mut removed = 0usize;
    for id in ids {
        removed += tx.execute("DELETE FROM collection WHERE id = ?1", [id])?;
    }
    cleanup_orphan_collection_tags(&tx)?;
    tx.commit()?;
    Ok(removed)
}

#[tauri::command]
pub fn collection_update_tags(
    db: State<'_, Db>,
    id: i64,
    tags: Vec<String>,
) -> Result<Vec<CollectionTagRef>, AppError> {
    with_conn(&db, |conn| update_collection_tags(conn, id, tags))
}

#[tauri::command]
pub fn collection_delete(db: State<'_, Db>, ids: Vec<i64>) -> Result<usize, AppError> {
    with_conn(&db, |conn| delete_collections(conn, ids))
}

fn media_relative_paths(
    conn: &Connection,
    id: &str,
) -> Result<(String, Vec<String>), AppError> {
    let media_path: String = conn
        .query_row("SELECT path FROM media WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()?
        .ok_or_else(|| AppError::not_found("素材不存在"))?;

    let mut stmt = conn.prepare("SELECT path FROM subtitle WHERE media_id = ?1")?;
    let subtitles = stmt
        .query_map([id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok((media_path, subtitles))
}

#[cfg(not(target_os = "android"))]
fn move_file_to_trash(path: &std::path::Path) -> Result<(), AppError> {
    trash::delete(path).map_err(|error| {
        eprintln!("[trash] {error}");
        AppError::new("trash_error", "移入回收站失败")
    })
}

#[cfg(target_os = "android")]
fn move_file_to_trash(_path: &std::path::Path) -> Result<(), AppError> {
    Err(AppError::new(
        "trash_unsupported",
        "Android 不支持系统回收站，请使用“从库中移除”",
    ))
}

/// 删除素材记录及其副本。`use_trash` 为 true 时把副本移入系统回收站，
/// Android 不支持系统回收站。数据库记录一律删除，cue 由外键级联清理。
fn delete_media_record(db: &Db, id: &str, use_trash: bool) -> Result<(), AppError> {
    let guard = db
        .conn
        .lock()
        .map_err(|_| AppError::new("db_locked", "数据库连接不可用"))?;

    let (media_path, subtitle_paths) = media_relative_paths(&guard, id)?;
    let mut targets = vec![media_path];
    targets.extend(subtitle_paths);

    for relative in &targets {
        let absolute = db.root.join(relative);
        if !absolute.exists() {
            continue;
        }
        if use_trash {
            move_file_to_trash(&absolute)?;
        } else if let Err(error) = fs::remove_file(&absolute) {
            if error.kind() != std::io::ErrorKind::NotFound {
                return Err(error.into());
            }
        }
    }

    guard.execute("DELETE FROM media WHERE id = ?1", [id])?;
    Ok(())
}

#[tauri::command]
pub fn media_remove(db: State<'_, Db>, id: String) -> Result<(), AppError> {
    delete_media_record(&db, &id, false)
}

#[tauri::command]
pub fn media_trash(db: State<'_, Db>, id: String) -> Result<(), AppError> {
    delete_media_record(&db, &id, true)
}

// ---------- 副本缺失检测与重新导入 ----------

const COPY_CHUNK: usize = 1024 * 1024;

fn human_size(bytes: i64) -> String {
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    let value = bytes.max(0) as f64;
    if value >= GB {
        format!("{:.1} GB", value / GB)
    } else if value >= MB {
        format!("{:.1} MB", value / MB)
    } else {
        format!("{:.0} KB", (value / 1024.0).max(1.0))
    }
}

/// 副本存在且大小与库内记录一致，才算完好。
fn copy_intact(root: &Path, relative: &str, size: i64) -> bool {
    match fs::metadata(root.join(relative)) {
        Ok(meta) => meta.is_file() && meta.len() == size.max(0) as u64,
        Err(_) => false,
    }
}

/// 全库刷新 `missing` 标记：只写发生变化的行，返回被标记缺失的素材数。
pub fn refresh_missing(conn: &Connection, root: &Path) -> Result<usize, AppError> {
    let rows: Vec<(String, String, i64, i64)> = {
        let mut stmt = conn.prepare("SELECT id, path, size, missing FROM media")?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };

    let mut missing_count = 0;
    for (id, path, size, missing) in rows {
        let intact = copy_intact(root, &path, size);
        if !intact {
            missing_count += 1;
        }
        let flag = i64::from(!intact);
        if flag != missing {
            conn.execute(
                "UPDATE media SET missing = ?2 WHERE id = ?1",
                rusqlite::params![id, flag],
            )?;
        }
    }
    Ok(missing_count)
}

/// 修复历史数据：早先导入流程只写了 subtitle 行没写句子，
/// 列表显示「已配字幕」但播放页没有可渲染的字幕。这里按磁盘副本重新解析补齐。
/// 返回修复的字幕条数。
pub fn repair_imported_subtitles(conn: &Connection, root: &Path) -> Result<usize, AppError> {
    let rows: Vec<(String, String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT s.id, s.path, s.format FROM subtitle s \
             WHERE NOT EXISTS (SELECT 1 FROM cue c WHERE c.subtitle_id = s.id)",
        )?;
        stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
    };

    let mut repaired = 0;
    for (subtitle_id, relative, format) in rows {
        let path = root.join(&relative);
        let Ok(bytes) = fs::read(&path) else {
            // 副本不在就先跳过，等用户手工重新加载字幕。
            continue;
        };
        let Ok(decoded) = subtitle::decode(&bytes, None) else {
            continue;
        };
        let Ok(cues) = subtitle::parse(&decoded.text, &format) else {
            continue;
        };

        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE subtitle SET line_count = ?2 WHERE id = ?1",
            rusqlite::params![subtitle_id, cues.len() as i64],
        )?;
        insert_cues(&tx, &subtitle_id, &cues)?;
        tx.commit()?;
        repaired += 1;
    }
    Ok(repaired)
}

/// 把来源文件复制回 `media/` 内的原相对路径。写入前校验文件名与大小，
/// 复制过程中重新计算哈希，与库内记录不一致时拒绝替换并清理临时文件。
fn reimport_file(
    root: &Path,
    relative: &str,
    file_name: &str,
    size: i64,
    hash: Option<&str>,
    source: &Path,
) -> Result<(), AppError> {
    let metadata = fs::metadata(source).map_err(|_| AppError::invalid("无法读取所选文件"))?;
    if !metadata.is_file() {
        return Err(AppError::invalid("请选择一个素材文件"));
    }

    let source_name = source
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    if !source_name.eq_ignore_ascii_case(file_name) {
        return Err(AppError::invalid(format!(
            "与记录不匹配：原文件名是「{file_name}」"
        )));
    }

    if metadata.len() as i64 != size {
        return Err(AppError::invalid(format!(
            "与记录不匹配：原文件大小为 {}，当前为 {}",
            human_size(size),
            human_size(metadata.len() as i64)
        )));
    }

    let dest = root.join(relative);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    let temp: PathBuf = dest.with_file_name(format!(
        "{}.reimport",
        dest.file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "copy".to_string())
    ));

    let result = (|| -> Result<String, AppError> {
        let mut input = File::open(source)
            .map_err(|_| AppError::new("io_error", "没有读取所选文件的权限"))?;
        let mut output = File::create(&temp).map_err(|_| {
            AppError::new("io_error", "无法在应用目录写入副本，请检查磁盘空间")
        })?;
        let mut hasher = Xxh3::new();
        let mut buffer = vec![0u8; COPY_CHUNK];

        loop {
            let read = input
                .read(&mut buffer)
                .map_err(|_| AppError::new("io_error", "读取所选文件失败"))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
            output.write_all(&buffer[..read]).map_err(|_| {
                AppError::new("io_error", "写入副本失败，请检查磁盘空间")
            })?;
        }

        output.flush()?;
        drop(output);
        Ok(format!("{:016x}", hasher.digest()))
    })();

    let digest = match result {
        Ok(digest) => digest,
        Err(error) => {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
    };

    if let Some(expected) = hash {
        if !expected.is_empty() && !expected.eq_ignore_ascii_case(&digest) {
            let _ = fs::remove_file(&temp);
            return Err(AppError::invalid(
                "与记录不匹配：文件内容与原素材不同",
            ));
        }
    }

    if dest.exists() {
        fs::remove_file(&dest)?;
    }
    fs::rename(&temp, &dest).map_err(|error| {
        eprintln!("[reimport] {error}");
        let _ = fs::remove_file(&temp);
        AppError::new("io_error", "替换副本失败，请检查文件是否被占用")
    })?;

    Ok(())
}

/// 单个素材副本校验，同时刷新 `missing` 标记。返回 `true` 表示副本完好。
#[tauri::command]
pub fn media_check(db: State<'_, Db>, id: String) -> Result<bool, AppError> {
    with_conn(&db, |conn| {
        let (path, size): (String, i64) = conn
            .query_row("SELECT path, size FROM media WHERE id = ?1", [&id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?
            .ok_or_else(|| AppError::not_found("素材不存在"))?;

        let intact = copy_intact(&db.root, &path, size);
        // 播放页每 2s 轮询一次，标记没变时不动库，减少无谓写入。
        conn.execute(
            "UPDATE media SET missing = ?2 WHERE id = ?1 AND missing <> ?2",
            rusqlite::params![id, i64::from(!intact)],
        )?;
        Ok(intact)
    })
}

/// 用用户重新选择的原始文件恢复副本：文件名与大小必须与记录一致，
/// 内容哈希也需吻合；成功后清除 `missing` 并允许重新读取元信息。
#[tauri::command]
pub fn media_reimport(db: State<'_, Db>, id: String, source: String) -> Result<(), AppError> {
    let root = db.root.clone();

    let (relative, file_name, size, hash): (String, String, i64, Option<String>) =
        with_conn(&db, |conn| {
            conn.query_row(
                "SELECT path, file_name, size, hash FROM media WHERE id = ?1",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::not_found("素材不存在"))
        })?;

    let source_path = PathBuf::from(&source);
    reimport_file(
        &root,
        &relative,
        &file_name,
        size,
        hash.as_deref(),
        &source_path,
    )?;

    // 字幕副本若也丢失，同目录同名的原字幕一并补回。
    let subtitles: Vec<(String, String)> = with_conn(&db, |conn| {
        let mut stmt = conn.prepare("SELECT path, format FROM subtitle WHERE media_id = ?1")?;
        let rows = stmt
            .query_map([&id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })?;

    let stem = source_path
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    for (sub_relative, format) in subtitles {
        let sub_dest = root.join(&sub_relative);
        if sub_dest.exists() {
            continue;
        }
        let candidate = source_path.with_file_name(format!("{stem}.{format}"));
        if candidate.is_file() {
            if let Some(parent) = sub_dest.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::copy(&candidate, &sub_dest);
        }
    }

    with_conn(&db, |conn| {
        conn.execute(
            "UPDATE media SET missing = 0, meta_failed = 0, source_path = ?2 WHERE id = ?1",
            rusqlite::params![id, source],
        )?;
        Ok(())
    })
}

// ---------- subtitle ----------

fn subtitle_row(conn: &Connection, media_id: &str) -> Result<Option<SubtitleRow>, AppError> {
    let row = conn
        .query_row(
            "SELECT id, media_id, path, format, encoding, offset_ms, line_count \
             FROM subtitle WHERE media_id = ?1 LIMIT 1",
            [media_id],
            |row| {
                Ok(SubtitleRow {
                    id: row.get("id")?,
                    media_id: row.get("media_id")?,
                    path: row.get("path")?,
                    format: row.get("format")?,
                    encoding: row.get("encoding")?,
                    offset_ms: row.get("offset_ms")?,
                    line_count: row.get("line_count")?,
                })
            },
        )
        .optional()?;
    Ok(row)
}

#[tauri::command]
pub fn subtitle_get_by_media(
    db: State<'_, Db>,
    media_id: String,
) -> Result<Option<SubtitleRow>, AppError> {
    with_conn(&db, |conn| subtitle_row(conn, &media_id))
}

/// 读取某个素材的全部句子。数量可能到 10 万级，只返回渲染必需字段。
#[tauri::command]
pub fn subtitle_cues(db: State<'_, Db>, media_id: String) -> Result<Vec<CueRow>, AppError> {
    with_conn(&db, |conn| {
        let mut stmt = conn.prepare(
            "SELECT c.\"index\", c.start_ms, c.end_ms, c.text FROM cue c \
             JOIN subtitle s ON s.id = c.subtitle_id \
             WHERE s.media_id = ?1 ORDER BY c.\"index\"",
        )?;
        let rows = stmt
            .query_map([&media_id], |row| {
                Ok(CueRow {
                    index: row.get(0)?,
                    start_ms: row.get(1)?,
                    end_ms: row.get(2)?,
                    text: row.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })
}

const SUBTITLE_MAX_BYTES: u64 = 50 * 1024 * 1024;

fn read_subtitle_file(path: &Path) -> Result<Vec<u8>, AppError> {
    let metadata =
        fs::metadata(path).map_err(|_| AppError::invalid("字幕文件不存在或无法读取"))?;
    if !metadata.is_file() {
        return Err(AppError::invalid("请选择一个字幕文件"));
    }
    if metadata.len() > SUBTITLE_MAX_BYTES {
        return Err(AppError::invalid("字幕文件过大（上限 50 MB）"));
    }
    fs::read(path).map_err(|error| {
        eprintln!("[subtitle] {error}");
        AppError::new("io_error", "没有读取字幕文件的权限")
    })
}

/// 批量写入句子，调用方负责开启事务。
fn insert_cues(conn: &Connection, subtitle_id: &str, cues: &[subtitle::Cue]) -> Result<(), AppError> {
    let mut stmt = conn.prepare(
        "INSERT INTO cue (subtitle_id, \"index\", start_ms, end_ms, text) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
    )?;
    for (index, cue) in cues.iter().enumerate() {
        stmt.execute(rusqlite::params![
            subtitle_id,
            index as i64,
            cue.start_ms,
            cue.end_ms,
            cue.text
        ])?;
    }
    Ok(())
}

/// 加载字幕：校验格式 → 解码 → 解析 → 复制副本 → 在一个事务里替换绑定与句子。
#[tauri::command]
pub fn subtitle_import(
    db: State<'_, Db>,
    media_id: String,
    source: String,
    encoding: Option<String>,
) -> Result<SubtitleLoadResult, AppError> {
    let source_path = PathBuf::from(&source);
    let ext = source_path
        .extension()
        .map(|value| value.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if !subtitle::is_supported_extension(&ext) {
        return Err(AppError::invalid("不支持的格式，请选择 srt / vtt / txt 字幕"));
    }

    let bytes = read_subtitle_file(&source_path)?;
    let decoded = subtitle::decode(&bytes, encoding.as_deref())?;
    let format = subtitle::format_of(&ext);
    let cues = subtitle::parse(&decoded.text, format)?;

    let subtitle_id = Uuid::new_v4().to_string();
    let relative = format!("media/{subtitle_id}.{ext}");
    let dest = db.root.join(&relative);
    fs::create_dir_all(db.media_dir())?;
    if let Err(error) = fs::write(&dest, &bytes) {
        eprintln!("[subtitle] {error}");
        return Err(AppError::new(
            "io_error",
            "无法保存字幕副本，请检查磁盘空间",
        ));
    }

    let line_count = cues.len() as i64;
    let stored_encoding = encoding.clone();

    let written = with_conn(&db, |conn| {
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM media WHERE id = ?1",
            [&media_id],
            |row| row.get(0),
        )?;
        if exists == 0 {
            return Err(AppError::not_found("素材不存在"));
        }

        let tx = conn.unchecked_transaction()?;
        // 替换只改绑定：旧 subtitle 行删除（cue 级联），磁盘上的旧字幕副本保留。
        tx.execute("DELETE FROM subtitle WHERE media_id = ?1", [&media_id])?;
        tx.execute(
            "INSERT INTO subtitle \
             (id, media_id, path, format, encoding, offset_ms, line_count) \
             VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)",
            rusqlite::params![
                subtitle_id,
                media_id,
                relative,
                format,
                stored_encoding,
                line_count
            ],
        )?;
        insert_cues(&tx, &subtitle_id, &cues)?;
        tx.commit()?;
        Ok(())
    });

    if let Err(error) = written {
        let _ = fs::remove_file(&dest);
        return Err(error);
    }

    Ok(SubtitleLoadResult {
        subtitle: SubtitleRow {
            id: subtitle_id,
            media_id,
            path: relative,
            format: format.to_string(),
            encoding: stored_encoding,
            offset_ms: 0,
            line_count,
        },
        count: line_count,
        suspect: decoded.suspect,
    })
}

/// 手动切换编码后重新解码、解析并替换句子；`None` 表示回到自动识别。
#[tauri::command]
pub fn subtitle_set_encoding(
    db: State<'_, Db>,
    media_id: String,
    encoding: Option<String>,
) -> Result<SubtitleLoadResult, AppError> {
    let (subtitle_id, relative, format): (String, String, String) = with_conn(&db, |conn| {
        conn.query_row(
            "SELECT id, path, format FROM subtitle WHERE media_id = ?1",
            [&media_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::not_found("这个素材还没有字幕"))
    })?;

    let bytes = read_subtitle_file(&db.root.join(&relative))?;
    let decoded = subtitle::decode(&bytes, encoding.as_deref())?;
    let cues = subtitle::parse(&decoded.text, &format)?;
    let line_count = cues.len() as i64;

    let updated = with_conn(&db, |conn| {
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE subtitle SET encoding = ?2, line_count = ?3 WHERE id = ?1",
            rusqlite::params![subtitle_id, encoding, line_count],
        )?;
        tx.execute("DELETE FROM cue WHERE subtitle_id = ?1", [&subtitle_id])?;
        insert_cues(&tx, &subtitle_id, &cues)?;
        tx.commit()?;
        subtitle_row(conn, &media_id)?.ok_or_else(|| AppError::not_found("这个素材还没有字幕"))
    })?;

    Ok(SubtitleLoadResult {
        subtitle: updated,
        count: line_count,
        suspect: decoded.suspect,
    })
}

// ---------- preference ----------

#[tauri::command]
pub fn pref_all(db: State<'_, Db>) -> Result<HashMap<String, String>, AppError> {
    with_conn(&db, |conn| {
        let mut stmt = conn.prepare("SELECT key, value FROM preference")?;
        let map = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        Ok(map)
    })
}

#[tauri::command]
pub fn pref_set(db: State<'_, Db>, key: String, value: String) -> Result<(), AppError> {
    if !db::is_known_preference(&key) {
        return Err(AppError::invalid(format!("未知的偏好项：{key}")));
    }
    with_conn(&db, |conn| {
        conn.execute(
            "INSERT INTO preference (key, value) VALUES (?1, ?2) \
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [&key, &value],
        )?;
        Ok(())
    })
}

/// 重置全部偏好（二次确认在界面上做），素材库、字幕绑定与播放进度不受影响。
#[tauri::command]
pub fn pref_reset(db: State<'_, Db>) -> Result<HashMap<String, String>, AppError> {
    with_conn(&db, |conn| {
        db::reset_preferences(conn)?;
        let mut stmt = conn.prepare("SELECT key, value FROM preference")?;
        let map = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        Ok(map)
    })
}

// ---------- fs / app ----------

#[tauri::command]
pub fn fs_app_paths(db: State<'_, Db>) -> Result<AppPaths, AppError> {
    Ok(AppPaths {
        data_dir: db.root.display().to_string(),
        db_path: db.db_path().display().to_string(),
        media_dir: db.media_dir().display().to_string(),
        cache_dir: db.root.join("cache").display().to_string(),
    })
}

/// 递归统计目录占用；目录不存在时按 0 计。
fn dir_size_recursive(dir: &Path) -> i64 {
    let mut total: i64 = 0;
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            total += dir_size_recursive(&entry.path());
        } else if meta.is_file() {
            total += meta.len() as i64;
        }
    }
    total
}

/// 存储与隐私分组用：素材副本、缓存与合计占用，以及数据目录路径。
#[tauri::command]
pub fn storage_info(db: State<'_, Db>) -> Result<StorageInfo, AppError> {
    let media_bytes = dir_size_recursive(&db.media_dir());
    let cache_bytes = dir_size_recursive(&db.root.join("cache"));
    let db_bytes = fs::metadata(db.db_path())
        .map(|meta| meta.len() as i64)
        .unwrap_or(0);
    Ok(StorageInfo {
        media_bytes,
        cache_bytes,
        total_bytes: media_bytes + cache_bytes + db_bytes,
        data_dir: db.root.display().to_string(),
        media_dir: db.media_dir().display().to_string(),
        cache_dir: db.root.join("cache").display().to_string(),
        default_data_dir: db.default_root.display().to_string(),
        is_custom_dir: db.is_custom_dir(),
    })
}

// ---------- 数据目录切换（D-46） ----------

/// 清掉目标目录里本应用的旧数据，让切换后是「全新开始」。
///
/// 只在目录里存在 `echoloop.db`（确认是本应用的数据目录）时才动
/// `media/` 与 `cache/`，避免误删用户自己选了某个盘根目录时的同名文件夹。
fn reset_data_dir(target: &Path) -> Result<(), AppError> {
    if !target.join("echoloop.db").exists() {
        return Ok(());
    }

    for name in ["echoloop.db", "echoloop.db-wal", "echoloop.db-shm"] {
        let path = target.join(name);
        if !path.exists() {
            continue;
        }
        fs::remove_file(&path).map_err(|error| {
            eprintln!("[data-dir] 删除旧数据库失败 {path:?}: {error}");
            AppError::new("io_error", "旧数据文件被占用，无法清空这个目录")
        })?;
    }

    for name in ["media", "cache"] {
        let path = target.join(name);
        if !path.exists() {
            continue;
        }
        fs::remove_dir_all(&path).map_err(|error| {
            eprintln!("[data-dir] 删除旧目录失败 {path:?}: {error}");
            AppError::new("io_error", "旧数据文件被占用，无法清空这个目录")
        })?;
    }
    Ok(())
}

/// 校验并准备新的数据目录：必须是绝对路径、可创建可写，且不含未清理的旧库。
fn prepare_target(target: &Path, current: &Path) -> Result<(), AppError> {
    if !target.is_absolute() {
        return Err(AppError::invalid("数据目录必须是绝对路径"));
    }
    if db::same_path(target, current) {
        return Err(AppError::invalid("这已经是当前数据目录"));
    }

    fs::create_dir_all(target).map_err(|error| {
        eprintln!("[data-dir] 创建目录失败 {target:?}: {error}");
        AppError::new("io_error", "无法创建或访问这个目录，请换一个位置")
    })?;

    if matches!(fs::metadata(target), Ok(meta) if !meta.is_dir()) {
        return Err(AppError::invalid("请选择一个文件夹，而不是文件"));
    }

    db::probe_writable(target)
        .map_err(|_| AppError::new("io_error", "这个目录没有写入权限，请换一个位置"))?;

    reset_data_dir(target)
}

/// 切换数据目录：准备全新空目录 → 写指针文件。切换后需要重启应用生效。
#[tauri::command]
pub fn storage_set_dir(db: State<'_, Db>, path: String) -> Result<(), AppError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid("请选择数据目录"));
    }
    let target = PathBuf::from(trimmed);

    prepare_target(&target, &db.root)?;
    db::save_location(&db.default_root, &target).map_err(|error| {
        eprintln!("[data-dir] 写指针文件失败：{error}");
        AppError::new("io_error", "无法保存数据目录设置，请检查磁盘空间")
    })?;
    Ok(())
}

/// 恢复默认数据目录（`<appDataDir>`），同样从空数据重新开始。
#[tauri::command]
pub fn storage_reset_dir(db: State<'_, Db>) -> Result<(), AppError> {
    let target = db.default_root.clone();

    prepare_target(&target, &db.root)?;
    db::save_location(&db.default_root, &target).map_err(|error| {
        eprintln!("[data-dir] 写指针文件失败：{error}");
        AppError::new("io_error", "无法保存数据目录设置，请检查磁盘空间")
    })?;
    Ok(())
}

/// 稍后重启应用，让新的数据目录生效。
#[tauri::command]
pub fn app_restart(app: AppHandle) -> Result<(), AppError> {
    let handle = app.clone();
    std::thread::spawn(move || {
        // 留一点时间把前端 toast 与已排队的偏好写入刷完。
        std::thread::sleep(std::time::Duration::from_millis(400));
        handle.restart();
    });
    Ok(())
}

/// 清空缓存目录（只删缓存文件，不动素材副本与数据库）。
#[tauri::command]
pub fn cache_clear(db: State<'_, Db>) -> Result<i64, AppError> {
    let cache_dir = db.root.join("cache");
    fs::create_dir_all(&cache_dir)?;
    let mut freed: i64 = 0;
    for entry in fs::read_dir(&cache_dir)?.flatten() {
        let path = entry.path();
        let size = path_size(&path);
        let result = if path.is_dir() {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        };
        match result {
            Ok(()) => freed += size,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                eprintln!("[cache] 清理失败 {path:?}: {error}");
                return Err(AppError::new("io_error", "部分缓存文件无法删除，请稍后重试"));
            }
        }
    }
    Ok(freed)
}

/// 单个路径的占用：目录递归求和，普通文件直接取长度。
fn path_size(path: &Path) -> i64 {
    match fs::metadata(path) {
        Ok(meta) if meta.is_dir() => dir_size_recursive(path),
        Ok(meta) => meta.len() as i64,
        Err(_) => 0,
    }
}

/// 删掉 `media/` 下的全部副本，返回释放的字节数。
///
/// 只要有一个文件删不掉就整批报错（此时还没动数据库），
/// 避免出现「库里已清空、磁盘上还留着孤儿文件」的半完成状态。
fn clear_media_files(media_dir: &Path) -> Result<i64, AppError> {
    fs::create_dir_all(media_dir)?;
    let mut freed: i64 = 0;
    for entry in fs::read_dir(media_dir)?.flatten() {
        let path = entry.path();
        let size = path_size(&path);
        let result = if path.is_dir() {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        };
        match result {
            Ok(()) => freed += size,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                eprintln!("[media] 清理失败 {path:?}: {error}");
                return Err(AppError::new(
                    "io_error",
                    "部分素材文件正在使用中，无法删除，请退出播放后再试",
                ));
            }
        }
    }
    Ok(freed)
}

/// 清理全部已导入素材（副本 + 字幕 + 库内记录），偏好与播放设置不动。
/// 只影响应用自己的副本，不会碰手机 / 电脑上的原文件。
#[tauri::command]
pub fn media_clear_all(db: State<'_, Db>) -> Result<i64, AppError> {
    let freed = clear_media_files(&db.media_dir())?;
    // subtitle / cue 通过外键 ON DELETE CASCADE 一起清掉。
    with_conn(&db, |conn| {
        conn.execute("DELETE FROM media", [])?;
        Ok(())
    })?;
    Ok(freed)
}

/// 用资源管理器定位到应用数据目录。
#[tauri::command]
pub fn fs_open_data_dir(app: AppHandle, db: State<'_, Db>) -> Result<(), AppError> {
    app.opener()
        .open_path(db.root.display().to_string(), None::<&str>)
        .map_err(|error| {
            eprintln!("[open-dir] {error}");
            AppError::new("open_failed", "无法打开数据目录")
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;
    use xxhash_rust::xxh3::xxh3_64;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("echoloop-cmd-{tag}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn digest(bytes: &[u8]) -> String {
        format!("{:016x}", xxh3_64(bytes))
    }

    /// 内存库 + 一条素材 + 一条字幕（两句），用于收藏相关用例。
    fn collection_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        db::migrate(&conn).unwrap();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m1', '课程', 'lesson.mp4', 'media/a.mp4', 'video', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO subtitle (id, media_id, path, format) VALUES ('s1', 'm1', 'media/a.srt', 'srt')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cue (subtitle_id, \"index\", start_ms, end_ms, text) VALUES \
             ('s1', 0, 0, 900, '第一句'), ('s1', 1, 900, 1800, '第二句')",
            [],
        )
        .unwrap();
        conn
    }

    #[test]
    fn toggle_collection_adds_then_removes_and_cleans_orphan_tags() {
        let conn = collection_db();

        let first =
            toggle_collection(&conn, "s1", 1, vec!["学习".into(), " 难点 ".into()]).unwrap();
        assert!(first.collected);
        assert!(first.id.is_some());

        let stored: (i64, String) = conn
            .query_row(
                "SELECT cue_index, sentence_text FROM collection",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(stored.0, 1);
        assert_eq!(stored.1, "第二句", "文本应来自 cue 表而非前端");

        let tags: Vec<String> = conn
            .prepare("SELECT name FROM tag WHERE scope = 'collection' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(tags, vec!["学习".to_string(), "难点".to_string()]);

        let second = toggle_collection(&conn, "s1", 1, Vec::new()).unwrap();
        assert!(!second.collected);
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM collection", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0);
        let orphan: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tag WHERE scope = 'collection'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(orphan, 0, "没有引用的收藏标签应被清理");
    }

    #[test]
    fn toggle_collection_rejects_unknown_cue() {
        let conn = collection_db();
        let error = toggle_collection(&conn, "s1", 99, Vec::new()).unwrap_err();
        assert_eq!(error.code, "not_found");
        assert_eq!(error.message, "句子不存在");
    }

    #[test]
    fn toggle_collection_keeps_media_tag_of_same_name() {
        let conn = collection_db();
        conn.execute(
            "INSERT INTO tag (id, name, scope, created_at) VALUES ('t-media', '难点', 'media', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_tag (media_id, tag_id) VALUES ('m1', 't-media')",
            [],
        )
        .unwrap();

        toggle_collection(&conn, "s1", 0, vec!["难点".into()]).unwrap();

        let collection_tag: String = conn
            .query_row(
                "SELECT id FROM tag WHERE name = '难点' AND scope = 'collection'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_ne!(collection_tag, "t-media", "同名标签不应复用素材标签行");

        let media_links: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_tag WHERE tag_id = 't-media'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(media_links, 1);
    }

    #[test]
    fn collected_cue_indices_are_sorted() {
        let conn = collection_db();
        toggle_collection(&conn, "s1", 1, Vec::new()).unwrap();
        toggle_collection(&conn, "s1", 0, Vec::new()).unwrap();

        let indices = collected_cue_indices(&conn, "s1").unwrap();
        assert_eq!(indices, vec![0, 1]);
        assert!(collected_cue_indices(&conn, "s-unknown").unwrap().is_empty());
    }

    #[test]
    fn collection_rejects_too_many_tags() {
        let conn = collection_db();
        let tags: Vec<String> = (0..6).map(|i| format!("标签{i}")).collect();
        let error = toggle_collection(&conn, "s1", 0, tags).unwrap_err();
        assert_eq!(error.message, "一条收藏最多 5 个标签");
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM collection", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0, "标签非法时不应留下半条收藏");
    }

    /// 再加一条素材 + 字幕，用于来源筛选。
    fn add_second_media(conn: &Connection) {
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, added_at) \
             VALUES ('m2', '播客', 'talk.mp3', 'media/b.mp3', 'audio', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO subtitle (id, media_id, path, format) VALUES ('s2', 'm2', 'media/b.srt', 'srt')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cue (subtitle_id, \"index\", start_ms, end_ms, text) VALUES ('s2', 0, 0, 500, '播客句')",
            [],
        )
        .unwrap();
    }

    #[test]
    #[ignore = "性能验收用，手动执行"]
    fn perf_collection_list_1000_rows() {
        let conn = collection_db();
        let tx = conn.unchecked_transaction().unwrap();
        for i in 0..1000 {
            tx.execute(
                "INSERT INTO collection \
                 (media_id, subtitle_id, cue_index, start_ms, end_ms, sentence_text, created_at) \
                 VALUES ('m1', 's1', ?1, 0, 100, '性能用例句子', ?1)",
                [i],
            )
            .unwrap();
            let id = tx.last_insert_rowid();
            for name in ["高频", "难点"] {
                let (tag_id, _) = ensure_tag(&tx, name, "collection").unwrap();
                tx.execute(
                    "INSERT OR IGNORE INTO collection_tag (collection_id, tag_id) VALUES (?1, ?2)",
                    rusqlite::params![id, tag_id],
                )
                .unwrap();
            }
        }
        tx.commit().unwrap();

        let start = std::time::Instant::now();
        let rows = list_collections(&conn, None, None).unwrap();
        let elapsed = start.elapsed();
        println!("collection_list 1000 行耗时 {:?}", elapsed);

        assert_eq!(rows.len(), 1000);
        assert_eq!(rows[0].tags.len(), 2);
        assert!(elapsed.as_millis() < 100, "1000 条列表查询应远低于 100ms");
    }

    #[test]
    fn update_collection_tags_replaces_and_cleans_orphans() {
        let conn = collection_db();
        let id = toggle_collection(&conn, "s1", 0, vec!["旧".into(), "保留".into()])
            .unwrap()
            .id
            .unwrap();

        let stored = update_collection_tags(&conn, id, vec!["新".into(), "保留".into()]).unwrap();
        let names: Vec<&str> = stored.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["新", "保留"]);

        let orphan: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tag WHERE name = '旧' AND scope = 'collection'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(orphan, 0, "换掉的旧标签应被清理");

        let cleared = update_collection_tags(&conn, id, Vec::new()).unwrap();
        assert!(cleared.is_empty());
        let tags: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tag WHERE scope = 'collection'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tags, 0);
        assert_eq!(collection_total(&conn).unwrap(), 1, "清空标签不删收藏");
    }

    #[test]
    fn update_collection_tags_rejects_missing_row() {
        let conn = collection_db();
        let error = update_collection_tags(&conn, 12345, Vec::new()).unwrap_err();
        assert_eq!(error.code, "not_found");
        assert_eq!(error.message, "该收藏已不存在");
    }

    #[test]
    fn delete_collections_batch_then_idempotent() {
        let conn = collection_db();
        let a = toggle_collection(&conn, "s1", 0, vec!["甲".into()])
            .unwrap()
            .id
            .unwrap();
        let b = toggle_collection(&conn, "s1", 1, vec!["甲".into(), "乙".into()])
            .unwrap()
            .id
            .unwrap();

        assert_eq!(delete_collections(&conn, vec![a, b]).unwrap(), 2);
        assert_eq!(collection_total(&conn).unwrap(), 0);
        assert_eq!(
            delete_collections(&conn, vec![a]).unwrap(),
            0,
            "重复删除不报错"
        );

        let tags: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tag WHERE scope = 'collection'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tags, 0);
        let links: i64 = conn
            .query_row("SELECT COUNT(*) FROM collection_tag", [], |r| r.get(0))
            .unwrap();
        assert_eq!(links, 0, "关联行随收藏级联删除");
    }

    #[test]
    fn delete_collections_with_empty_ids_is_noop() {
        let conn = collection_db();
        toggle_collection(&conn, "s1", 0, Vec::new()).unwrap();
        assert_eq!(delete_collections(&conn, Vec::new()).unwrap(), 0);
        assert_eq!(collection_total(&conn).unwrap(), 1);
    }

    #[test]
    fn collection_list_orders_by_time_and_groups_tags() {
        let conn = collection_db();
        toggle_collection(&conn, "s1", 0, vec!["b".into(), "a".into()]).unwrap();
        toggle_collection(&conn, "s1", 1, vec!["a".into()]).unwrap();

        let rows = list_collections(&conn, None, None).unwrap();
        assert_eq!(rows.len(), 2, "标签不能把行数放大");
        assert_eq!(rows[0].cue_index, 1, "后收藏的排在前面");
        assert_eq!(rows[0].media_file_name, "lesson.mp4");
        assert_eq!(rows[0].tags.len(), 1);

        let names: Vec<&str> = rows[1].tags.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["a", "b"], "标签按名称排序");
    }

    #[test]
    fn collection_filters_by_source_and_tag() {
        let conn = collection_db();
        add_second_media(&conn);
        toggle_collection(&conn, "s1", 0, vec!["重点".into()]).unwrap();
        toggle_collection(&conn, "s2", 0, vec!["重点".into()]).unwrap();

        let by_source = list_collections(&conn, Some("m2"), None).unwrap();
        assert_eq!(by_source.len(), 1);
        assert_eq!(by_source[0].media_id, "m2");

        let tag_id: String = conn
            .query_row(
                "SELECT id FROM tag WHERE name = '重点' AND scope = 'collection'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let by_tag = list_collections(&conn, None, Some(&tag_id)).unwrap();
        assert_eq!(by_tag.len(), 2);

        let combo = list_collections(&conn, Some("m2"), Some(&tag_id)).unwrap();
        assert_eq!(combo.len(), 1);
        assert_eq!(combo[0].media_id, "m2");

        let none = list_collections(&conn, Some("m1"), None).unwrap();
        assert_eq!(none.len(), 1);
    }

    #[test]
    fn collection_sources_tags_and_count_stay_in_sync() {
        let conn = collection_db();
        add_second_media(&conn);
        toggle_collection(&conn, "s1", 0, vec!["重点".into()]).unwrap();
        toggle_collection(&conn, "s1", 1, vec!["重点".into(), "复习".into()]).unwrap();
        toggle_collection(&conn, "s2", 0, Vec::new()).unwrap();

        assert_eq!(collection_total(&conn).unwrap(), 3);

        let sources = collection_source_list(&conn).unwrap();
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[0].file_name, "lesson.mp4");
        assert_eq!(sources[0].count, 2);
        assert_eq!(sources[1].file_name, "talk.mp3");

        let tags = collection_tag_counts(&conn).unwrap();
        let names: Vec<(&str, i64)> = tags.iter().map(|t| (t.name.as_str(), t.count)).collect();
        assert_eq!(names, vec![("复习", 1), ("重点", 2)]);

        // 取消一条后，计数与标签统计同步变化。
        toggle_collection(&conn, "s1", 1, Vec::new()).unwrap();
        assert_eq!(collection_total(&conn).unwrap(), 2);
        let tags = collection_tag_counts(&conn).unwrap();
        assert_eq!(tags.len(), 1, "「复习」已无引用，应被清理");
        assert_eq!(tags[0].count, 1);
    }

    #[test]
    fn reimport_restores_copy() {
        let root = temp_dir("reimport-root");
        let source_dir = temp_dir("reimport-source");
        fs::create_dir_all(root.join("media")).unwrap();

        let content = vec![9u8; 4096];
        let source = source_dir.join("lesson01.mp4");
        fs::write(&source, &content).unwrap();
        let hash = digest(&content);
        let relative = "media/copy.mp4";

        reimport_file(
            &root,
            relative,
            "lesson01.mp4",
            content.len() as i64,
            Some(&hash),
            &source,
        )
        .unwrap();
        assert!(root.join(relative).is_file());

        // 副本被删掉后可原样恢复。
        fs::remove_file(root.join(relative)).unwrap();
        reimport_file(
            &root,
            relative,
            "lesson01.mp4",
            content.len() as i64,
            Some(&hash),
            &source,
        )
        .unwrap();
        assert_eq!(fs::read(root.join(relative)).unwrap(), content);

        drop(fs::remove_dir_all(&root));
        drop(fs::remove_dir_all(&source_dir));
    }

    #[test]
    fn reimport_rejects_name_size_and_hash_mismatch() {
        let root = temp_dir("reject-root");
        fs::create_dir_all(root.join("media")).unwrap();
        let source_dir = temp_dir("reject-source");
        let relative = "media/copy.mp4";
        let content = vec![3u8; 2048];
        let hash = digest(&content);

        // 文件名不同
        let renamed = source_dir.join("lesson02.mp4");
        fs::write(&renamed, &content).unwrap();
        let error = reimport_file(
            &root,
            relative,
            "lesson01.mp4",
            content.len() as i64,
            Some(&hash),
            &renamed,
        )
        .unwrap_err();
        assert!(error.message.contains("原文件名"));

        // 同名但大小差很多
        let big_dir = temp_dir("reject-big");
        let big = big_dir.join("lesson01.mp4");
        fs::write(&big, vec![1u8; 200_000]).unwrap();
        let error = reimport_file(
            &root,
            relative,
            "lesson01.mp4",
            content.len() as i64,
            Some(&hash),
            &big,
        )
        .unwrap_err();
        assert!(error.message.contains("原文件大小"));

        // 同名同大小但内容不同
        let other_dir = temp_dir("reject-other");
        let other = other_dir.join("lesson01.mp4");
        fs::write(&other, vec![4u8; 2048]).unwrap();
        let error = reimport_file(
            &root,
            relative,
            "lesson01.mp4",
            content.len() as i64,
            Some(&hash),
            &other,
        )
        .unwrap_err();
        assert!(error.message.contains("文件内容"));

        // 三种情况都不应留下副本或临时文件。
        assert!(!root.join(relative).exists());
        let leftovers: Vec<String> = fs::read_dir(root.join("media"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert!(leftovers.is_empty(), "残留文件：{leftovers:?}");

        for dir in [&root, &source_dir, &big_dir, &other_dir] {
            drop(fs::remove_dir_all(dir));
        }
    }

    #[test]
    fn refresh_missing_flags_deleted_and_truncated_copies() {
        let root = temp_dir("missing-root");
        fs::create_dir_all(root.join("media")).unwrap();
        let conn = db::open(&root.join("echoloop.db")).unwrap();

        fs::write(root.join("media/a.mp4"), vec![1u8; 1024]).unwrap();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, size, added_at) \
             VALUES ('a', 'a', 'a.mp4', 'media/a.mp4', 'video', 1024, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, size, added_at) \
             VALUES ('b', 'b', 'b.mp3', 'media/b.mp3', 'audio', 2048, 0)",
            [],
        )
        .unwrap();

        assert_eq!(refresh_missing(&conn, &root).unwrap(), 1);
        let missing_a: i64 = conn
            .query_row("SELECT missing FROM media WHERE id = 'a'", [], |row| row.get(0))
            .unwrap();
        let missing_b: i64 = conn
            .query_row("SELECT missing FROM media WHERE id = 'b'", [], |row| row.get(0))
            .unwrap();
        assert_eq!((missing_a, missing_b), (0, 1));

        // 大小与记录不符也算缺失。
        fs::write(root.join("media/b.mp3"), vec![0u8; 10]).unwrap();
        assert_eq!(refresh_missing(&conn, &root).unwrap(), 1);
        fs::write(root.join("media/b.mp3"), vec![0u8; 2048]).unwrap();
        assert_eq!(refresh_missing(&conn, &root).unwrap(), 0);

        drop(conn);
        drop(fs::remove_dir_all(&root));
    }

    #[test]
    fn prepare_target_rejects_relative_and_same_dir() {
        let root = temp_dir("prepare-root");
        fs::create_dir_all(root.join("media")).unwrap();

        let relative = PathBuf::from("some/where");
        assert!(prepare_target(&relative, &root).is_err(), "相对路径应被拒绝");

        let error = prepare_target(&root, &root).unwrap_err();
        assert!(error.message.contains("已经是当前数据目录"));

        drop(fs::remove_dir_all(&root));
    }

    #[test]
    fn prepare_target_creates_dir_and_wipes_old_app_data() {
        let current = temp_dir("prepare-current");
        let target = temp_dir("prepare-target");
        fs::create_dir_all(target.join("media")).unwrap();
        fs::write(target.join("media/a.mp4"), vec![1u8; 32]).unwrap();
        fs::write(target.join("echoloop.db"), b"old").unwrap();
        fs::write(target.join("echoloop.db-wal"), b"old").unwrap();
        // 用户自己放的文件必须留着。
        fs::write(target.join("notes.txt").as_path(), b"keep me").unwrap();

        prepare_target(&target, &current).unwrap();

        assert!(!target.join("echoloop.db").exists());
        assert!(!target.join("echoloop.db-wal").exists());
        assert!(!target.join("media").exists());
        assert!(target.join("notes.txt").is_file(), "非本应用的文件不应被删除");
        assert!(db::probe_writable(&target).is_ok());

        drop(fs::remove_dir_all(&current));
        drop(fs::remove_dir_all(&target));
    }

    #[test]
    fn prepare_target_keeps_unrelated_dir_untouched() {
        let current = temp_dir("prepare-plain-current");
        let target = temp_dir("prepare-plain-target");
        // 没有 echoloop.db 的目录里即使有同名 media 也不是本应用的数据。
        fs::create_dir_all(target.join("media")).unwrap();
        fs::write(target.join("media/song.mp3"), b"x").unwrap();

        prepare_target(&target, &current).unwrap();
        assert!(target.join("media/song.mp3").is_file());

        drop(fs::remove_dir_all(&current));
        drop(fs::remove_dir_all(&target));
    }

    #[test]
    fn clear_media_files_removes_copies_and_reports_size() {
        let root = temp_dir("clear-media");
        let media_dir = root.join("media");
        fs::create_dir_all(media_dir.join("nested")).unwrap();
        fs::write(media_dir.join("a.mp4"), vec![7u8; 1024]).unwrap();
        fs::write(media_dir.join("a.srt"), vec![7u8; 100]).unwrap();
        fs::write(media_dir.join("nested/b.mp3"), vec![7u8; 256]).unwrap();

        let freed = clear_media_files(&media_dir).unwrap();
        assert_eq!(freed, 1024 + 100 + 256);
        assert_eq!(fs::read_dir(&media_dir).unwrap().count(), 0, "应清空 media 目录");

        // 目录本来就空时返回 0，不报错（重复点击不会失败）。
        assert_eq!(clear_media_files(&media_dir).unwrap(), 0);

        drop(fs::remove_dir_all(&root));
    }

    #[test]
    fn clearing_media_rows_cascades_to_subtitle_and_cue() {
        let root = temp_dir("clear-rows");
        fs::create_dir_all(root.join("media")).unwrap();
        let conn = db::open(&root.join("echoloop.db")).unwrap();
        conn.execute(
            "INSERT INTO media (id, title, file_name, path, type, size, added_at) \
             VALUES ('m1', 'm1', 'm1.mp4', 'media/m1.mp4', 'video', 10, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO subtitle (id, media_id, path, format, line_count) \
             VALUES ('s1', 'm1', 'media/m1.srt', 'srt', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cue (subtitle_id, \"index\", start_ms, end_ms, text) \
             VALUES ('s1', 0, 0, 1000, 'hello')",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM media", []).unwrap();

        for table in ["media", "subtitle", "cue"] {
            let count: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
                .unwrap();
            assert_eq!(count, 0, "{table} 应被级联清空");
        }

        drop(conn);
        drop(fs::remove_dir_all(&root));
    }
}