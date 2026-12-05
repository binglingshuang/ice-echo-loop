//! 命令层与前端共享的数据结构。字段按 camelCase 序列化。

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaRow {
    pub id: String,
    pub title: String,
    pub file_name: String,
    /// 相对应用数据目录的路径，如 `media/{uuid}.mp4`。
    pub path: String,
    pub source_path: Option<String>,
    pub hash: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub duration_ms: Option<i64>,
    pub size: i64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub added_at: i64,
    pub last_played_at: Option<i64>,
    pub last_position_ms: i64,
    pub last_cue_index: Option<i64>,
    pub meta_failed: bool,
    pub missing: bool,
    pub subtitle_id: Option<String>,
    pub subtitle_line_count: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCounts {
    pub total: i64,
    pub recent: i64,
    pub unmatched: i64,
    /// 素材副本总字节数。
    pub bytes: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleRow {
    pub id: String,
    pub media_id: String,
    pub path: String,
    pub format: String,
    pub encoding: Option<String>,
    pub offset_ms: i64,
    pub line_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    pub data_dir: String,
    pub db_path: String,
    pub media_dir: String,
    pub cache_dir: String,
}