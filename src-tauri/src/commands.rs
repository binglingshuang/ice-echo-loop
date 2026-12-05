//! Tauri 命令层。命令按 `media_* / subtitle_* / pref_* / fs_*` 分组，
//! 统一返回 `Result<T, AppError>`；数据库访问集中在这里，前端不直连 SQL。

use crate::db::{self, Db};
use crate::error::AppError;
use crate::models::{AppPaths, MediaCounts, MediaRow, SubtitleRow};
use rusqlite::{Connection, OptionalExtension};
use std::collections::HashMap;
use tauri::State;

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
        subtitle_id: row.get("subtitle_id")?,
        subtitle_line_count: row.get("subtitle_line_count")?,
    })
}

const MEDIA_SELECT: &str = "SELECT m.id, m.title, m.file_name, m.path, m.source_path, m.hash, \
     m.type, m.duration_ms, m.size, m.width, m.height, m.added_at, m.last_played_at, \
     m.last_position_ms, m.last_cue_index, m.meta_failed, m.missing, \
     s.id AS subtitle_id, s.line_count AS subtitle_line_count \
     FROM media m LEFT JOIN subtitle s ON s.media_id = m.id";

// ---------- media ----------

#[tauri::command]
pub fn media_list(db: State<'_, Db>) -> Result<Vec<MediaRow>, AppError> {
    with_conn(&db, |conn| {
        let mut stmt = conn.prepare(&format!("{MEDIA_SELECT} ORDER BY m.added_at DESC"))?;
        let rows = stmt
            .query_map([], map_media)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })
}

#[tauri::command]
pub fn media_get(db: State<'_, Db>, id: String) -> Result<MediaRow, AppError> {
    with_conn(&db, |conn| {
        conn.query_row(&format!("{MEDIA_SELECT} WHERE m.id = ?1"), [&id], map_media)
            .optional()?
            .ok_or_else(|| AppError::not_found("素材不存在"))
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

#[tauri::command]
pub fn media_counts(db: State<'_, Db>) -> Result<MediaCounts, AppError> {
    with_conn(&db, |conn| {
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
    })
}

// ---------- subtitle ----------

#[tauri::command]
pub fn subtitle_get_by_media(
    db: State<'_, Db>,
    media_id: String,
) -> Result<Option<SubtitleRow>, AppError> {
    with_conn(&db, |conn| {
        let row = conn
            .query_row(
                "SELECT id, media_id, path, format, encoding, offset_ms, line_count \
                 FROM subtitle WHERE media_id = ?1 LIMIT 1",
                [&media_id],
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