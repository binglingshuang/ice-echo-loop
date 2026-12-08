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
    /// 格式兼容性：`ok` 可播放 / `maybe` 可能无法播放 / `no` 当前系统无法播放 / NULL 未探测。
    pub play_status: Option<String>,
    pub subtitle_id: Option<String>,
    pub subtitle_line_count: Option<i64>,
    /// 该素材的标签名，按名称排序。
    pub tags: Vec<String>,
}

/// 标签 + 关联素材数，供侧栏与标签选择器使用。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagRow {
    pub id: String,
    pub name: String,
    pub media_count: i64,
}

/// 句子收藏的切换结果。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleResult {
    /// true 表示本次是「收藏」，false 表示「取消收藏」。
    pub collected: bool,
    /// 收藏条目的自增 id；取消收藏时返回被删掉的 id。
    pub id: Option<i64>,
}

/// 收藏条目上挂的标签，只要 id 与名字。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionTagRef {
    pub id: String,
    pub name: String,
}

/// 收藏夹列表的一行。来源文件名与标题从 `media` 关联读出，不做快照。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionRow {
    pub id: i64,
    pub media_id: String,
    pub subtitle_id: String,
    pub cue_index: i64,
    pub start_ms: i64,
    pub end_ms: i64,
    pub sentence_text: String,
    pub created_at: i64,
    pub media_file_name: String,
    pub media_title: String,
    pub tags: Vec<CollectionTagRef>,
}

/// 来源筛选下拉的一项。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionSource {
    pub media_id: String,
    pub file_name: String,
    pub title: String,
    pub count: i64,
}

/// 标签筛选下拉的一项，只统计被收藏引用的收藏标签。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionTagCount {
    pub id: String,
    pub name: String,
    pub count: i64,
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
pub struct CueRow {
    /// 句序号，从 0 开始，与库内 `cue.index` 一致。
    pub index: i64,
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleLoadResult {
    pub subtitle: SubtitleRow,
    /// 解析出的句子数。
    pub count: i64,
    /// 解码后出现替换符，提示用户可能需要手动切换编码。
    pub suspect: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    pub data_dir: String,
    pub db_path: String,
    pub media_dir: String,
    pub cache_dir: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    /// 素材副本（含字幕副本）占用。
    pub media_bytes: i64,
    /// 缓存目录占用。
    pub cache_bytes: i64,
    /// 素材 + 缓存 + 数据库文件。
    pub total_bytes: i64,
    pub data_dir: String,
    pub media_dir: String,
    pub cache_dir: String,
    /// 安装默认的数据目录，供「恢复默认目录」使用。
    pub default_data_dir: String,
    /// 当前是否在用自定义目录。
    pub is_custom_dir: bool,
}