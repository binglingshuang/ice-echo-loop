//! 导入服务：把选中的音视频（及同目录同名字幕）复制到 `<appDataDir>/media/`，
//! 文件名使用生成的 UUID，库内只存相对路径。复制在独立线程执行，通过事件回报进度，
//! 支持取消；取消或失败时删除半成品。

use crate::db::{self, Db, now_ms};
use crate::error::AppError;
use crate::subtitle;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;
use xxhash_rust::xxh3::Xxh3;

const AUDIO_EXT: &[&str] = &["mp3", "m4a", "aac", "wav", "flac", "ogg"];
const VIDEO_EXT: &[&str] = &["mp4", "mkv", "webm"];
const SUBTITLE_EXT: &[&str] = &["srt", "vtt", "txt"];
const CHUNK: usize = 1024 * 1024;

#[derive(Default)]
pub struct ImportState {
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub job_id: String,
    pub file_name: String,
    pub index: usize,
    pub total: usize,
    pub copied_bytes: u64,
    pub total_bytes: u64,
    pub phase: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItemResult {
    pub file_name: String,
    pub status: String,
    pub reason: Option<String>,
    pub media_id: Option<String>,
    pub subtitle_paired: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub job_id: String,
    pub succeeded: usize,
    pub skipped: usize,
    pub failed: usize,
    pub canceled: bool,
    pub items: Vec<ImportItemResult>,
}

struct Candidate {
    media: PathBuf,
    subtitle: Option<PathBuf>,
}

enum Outcome {
    Imported {
        media_id: String,
        subtitle_paired: bool,
    },
    Skipped(String),
    Failed(String),
    Canceled,
}

fn ext_of(path: &Path) -> String {
    path.extension()
        .map(|value| value.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn stem_of(path: &Path) -> String {
    path.file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| path.display().to_string())
}

fn is_media_ext(ext: &str) -> bool {
    AUDIO_EXT.contains(&ext) || VIDEO_EXT.contains(&ext)
}

fn is_incomplete_name(path: &Path) -> bool {
    let name = file_name_of(path).to_lowercase();
    [".part", ".crdownload", ".tmp"]
        .iter()
        .any(|suffix| name.ends_with(suffix))
}

fn format_size(bytes: u64) -> String {
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    let value = bytes as f64;
    if value >= GB {
        format!("{:.1} GB", value / GB)
    } else {
        format!("{:.0} MB", (value / MB).max(0.1))
    }
}

fn failed_item(path: &Path, reason: impl Into<String>) -> ImportItemResult {
    ImportItemResult {
        file_name: file_name_of(path),
        status: "failed".into(),
        reason: Some(reason.into()),
        media_id: None,
        subtitle_paired: false,
    }
}

/// 导入时就把同名字幕解析成句子：只记 subtitle 行、不写 cue 的话，
/// 播放页拿到的句子列表是空的，字幕不会显示。解析失败返回 `None`，不影响素材导入。
fn parse_subtitle_file(path: &Path, ext: &str) -> Option<Vec<subtitle::Cue>> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > 50 * 1024 * 1024 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let decoded = subtitle::decode(&bytes, None).ok()?;
    subtitle::parse(&decoded.text, subtitle::format_of(ext)).ok()
}

fn find_sibling_subtitle(media: &Path) -> Option<PathBuf> {
    let parent = media.parent()?;
    let stem = stem_of(media);
    for ext in SUBTITLE_EXT {
        let candidate = parent.join(format!("{stem}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// 把用户选择（文件或目录）展开成「主文件 + 可选同名字幕」的候选列表。
fn expand(paths: &[String], results: &mut Vec<ImportItemResult>) -> Vec<Candidate> {
    let mut candidates = Vec::new();

    for raw in paths {
        let path = PathBuf::from(raw);

        if is_incomplete_name(&path) {
            results.push(failed_item(
                &path,
                "文件尚未下载完成（.part / .crdownload / .tmp），请先下载完整文件",
            ));
            continue;
        }

        if path.is_dir() {
            let mut subtitles: HashMap<String, PathBuf> = HashMap::new();
            let mut media_files: Vec<PathBuf> = Vec::new();

            if let Ok(entries) = fs::read_dir(&path) {
                for entry in entries.flatten() {
                    let file = entry.path();
                    if !file.is_file() {
                        continue;
                    }
                    if is_incomplete_name(&file) {
                        results.push(failed_item(
                            &file,
                            "文件尚未下载完成（.part / .crdownload / .tmp），请先下载完整文件",
                        ));
                        continue;
                    }
                    let ext = ext_of(&file);
                    if SUBTITLE_EXT.contains(&ext.as_str()) {
                        subtitles.entry(stem_of(&file)).or_insert(file);
                    } else if is_media_ext(&ext) {
                        media_files.push(file);
                    }
                }
            }

            for media in media_files {
                let subtitle = subtitles.remove(&stem_of(&media));
                candidates.push(Candidate { media, subtitle });
            }
            // 目录里没有同名音视频的孤立字幕直接忽略（不当作失败）。
        } else if path.is_file() {
            let ext = ext_of(&path);
            if SUBTITLE_EXT.contains(&ext.as_str()) {
                results.push(failed_item(&path, "字幕需要与同名音视频一起导入"));
            } else if is_media_ext(&ext) {
                let subtitle = find_sibling_subtitle(&path);
                candidates.push(Candidate {
                    media: path,
                    subtitle,
                });
            } else {
                results.push(failed_item(&path, "不支持的格式"));
            }
        } else {
            results.push(failed_item(&path, "文件不存在"));
        }
    }

    candidates
}

fn emit_progress(
    app: &AppHandle,
    job_id: &str,
    file_name: &str,
    index: usize,
    total: usize,
    copied_bytes: u64,
    total_bytes: u64,
    phase: &str,
) {
    let _ = app.emit(
        "import://progress",
        ImportProgress {
            job_id: job_id.to_string(),
            file_name: file_name.to_string(),
            index,
            total,
            copied_bytes,
            total_bytes,
            phase: phase.to_string(),
        },
    );
}

/// 返回 `None` 表示被用户取消。
fn hash_file(
    path: &Path,
    cancel: &AtomicBool,
    mut tick: impl FnMut(u64),
) -> std::io::Result<Option<String>> {
    let mut file = File::open(path)?;
    let mut hasher = Xxh3::new();
    let mut buffer = vec![0u8; CHUNK];
    let mut read_total: u64 = 0;

    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        read_total += read as u64;
        tick(read_total);
        if cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
    }

    Ok(Some(format!("{:016x}", hasher.digest())))
}

/// 返回 `Ok(false)` 表示被取消（目标文件已清理）。
fn copy_file(
    src: &Path,
    dest: &Path,
    cancel: &AtomicBool,
    mut tick: impl FnMut(u64),
) -> std::io::Result<bool> {
    let mut input = File::open(src)?;
    let mut output = File::create(dest)?;
    let mut buffer = vec![0u8; CHUNK];
    let mut copied: u64 = 0;

    loop {
        let read = input.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        output.write_all(&buffer[..read])?;
        copied += read as u64;
        tick(copied);
        if cancel.load(Ordering::SeqCst) {
            drop(output);
            let _ = fs::remove_file(dest);
            return Ok(false);
        }
    }

    output.flush()?;
    Ok(true)
}

fn import_candidate(
    conn: &Connection,
    media_dir: &Path,
    cancel: &AtomicBool,
    candidate: &Candidate,
    mut report: impl FnMut(u64, u64, &str),
) -> Outcome {
    let src = &candidate.media;
    let file_name = file_name_of(src);

    let metadata = match fs::metadata(src) {
        Ok(metadata) => metadata,
        Err(_) => return Outcome::Failed("无法读取文件".into()),
    };
    let size = metadata.len();

    if let Err(error) = File::open(src) {
        return Outcome::Failed(
            if error.kind() == std::io::ErrorKind::PermissionDenied {
                "没有读取权限".to_string()
            } else {
                "无法读取文件".to_string()
            },
        );
    }

    if size == 0 {
        return Outcome::Failed("文件为空，可能尚未下载完成".into());
    }

    let hash = match hash_file(src, cancel, |read| report(read, size, "hashing")) {
        Ok(Some(hash)) => hash,
        Ok(None) => return Outcome::Canceled,
        Err(error) => return Outcome::Failed(format!("读取失败：{error}")),
    };

    let existing = conn
        .query_row(
            "SELECT title FROM media WHERE hash = ?1 AND size = ?2 LIMIT 1",
            params![hash, size as i64],
            |row| row.get::<_, String>(0),
        )
        .optional();

    match existing {
        Ok(Some(title)) => return Outcome::Skipped(format!("已存在，已跳过（{title}）")),
        Ok(None) => {}
        Err(error) => return Outcome::Failed(format!("去重查询失败：{error}")),
    }

    let ext = ext_of(src);
    let kind = if AUDIO_EXT.contains(&ext.as_str()) {
        "audio"
    } else {
        "video"
    };

    let media_id = Uuid::new_v4().to_string();
    let dest = media_dir.join(format!("{media_id}.{ext}"));

    report(0, size, "copying");

    match copy_file(src, &dest, cancel, |copied| report(copied, size, "copying")) {
        Ok(true) => {}
        Ok(false) => return Outcome::Canceled,
        Err(error) => {
            let _ = fs::remove_file(&dest);
            return Outcome::Failed(format!("复制失败：{error}"));
        }
    }

    // 字幕随主文件复制，文件名同样用 UUID，库内记录相对路径；
    // 句子在这里一次性解析入库，播放页才能直接渲染。
    let mut subtitle_row: Option<(String, String, String, Vec<subtitle::Cue>)> = None;

    if let Some(subtitle_src) = &candidate.subtitle {
        let sub_ext = ext_of(subtitle_src);
        if SUBTITLE_EXT.contains(&sub_ext.as_str()) {
            if let Some(cues) = parse_subtitle_file(subtitle_src, &sub_ext) {
                let sub_id = Uuid::new_v4().to_string();
                let sub_dest = media_dir.join(format!("{sub_id}.{sub_ext}"));
                if fs::copy(subtitle_src, &sub_dest).is_ok() {
                    let sub_path = format!("media/{sub_id}.{sub_ext}");
                    subtitle_row = Some((sub_id, sub_path, sub_ext, cues));
                }
            }
        }
    }

    let insert = (|| -> rusqlite::Result<()> {
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO media (id, title, file_name, path, source_path, hash, type, size, added_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                media_id,
                stem_of(src),
                file_name,
                format!("media/{media_id}.{ext}"),
                src.display().to_string(),
                hash,
                kind,
                size as i64,
                now_ms(),
            ],
        )?;

        if let Some((sub_id, sub_path, sub_ext, cues)) = &subtitle_row {
            tx.execute(
                "INSERT INTO subtitle (id, media_id, path, format, encoding, offset_ms, line_count) \
                 VALUES (?1, ?2, ?3, ?4, NULL, 0, ?5)",
                params![sub_id, media_id, sub_path, sub_ext, cues.len() as i64],
            )?;

            let mut stmt = tx.prepare(
                "INSERT INTO cue (subtitle_id, \"index\", start_ms, end_ms, text) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for (index, cue) in cues.iter().enumerate() {
                stmt.execute(params![
                    sub_id,
                    index as i64,
                    cue.start_ms,
                    cue.end_ms,
                    cue.text
                ])?;
            }
        }

        tx.commit()
    })();

    if let Err(error) = insert {
        let _ = fs::remove_file(&dest);
        if let Some((sub_id, _, sub_ext, _)) = &subtitle_row {
            let _ = fs::remove_file(media_dir.join(format!("{sub_id}.{sub_ext}")));
        }
        return Outcome::Failed(format!("入库失败：{error}"));
    }

    report(size, size, "done");

    Outcome::Imported {
        media_id,
        subtitle_paired: subtitle_row.is_some(),
    }
}

/// 生产环境包装：按 120ms 节流把进度发成 Tauri 事件。
#[allow(clippy::too_many_arguments)]
fn import_one(
    app: &AppHandle,
    conn: &Connection,
    media_dir: &Path,
    job_id: &str,
    cancel: &AtomicBool,
    candidate: &Candidate,
    index: usize,
    total: usize,
) -> Outcome {
    let file_name = file_name_of(&candidate.media);
    let mut last_tick = Instant::now();

    import_candidate(conn, media_dir, cancel, candidate, |copied, total_bytes, phase| {
        if phase == "done" || last_tick.elapsed() >= Duration::from_millis(120) {
            last_tick = Instant::now();
            emit_progress(
                app,
                job_id,
                &file_name,
                index,
                total,
                copied,
                total_bytes,
                phase,
            );
        }
    })
}

fn run_import(
    app: &AppHandle,
    root: &Path,
    paths: &[String],
    job_id: &str,
    cancel: &AtomicBool,
) -> ImportSummary {
    let mut items: Vec<ImportItemResult> = Vec::new();
    let candidates = expand(paths, &mut items);
    let total = candidates.len();

    let conn = match db::open(&root.join("echoloop.db")) {
        Ok(conn) => conn,
        Err(error) => {
            eprintln!("[import] 打开数据库失败：{error}");
            items.push(ImportItemResult {
                file_name: String::new(),
                status: "failed".into(),
                reason: Some("数据库不可用".into()),
                media_id: None,
                subtitle_paired: false,
            });
            return ImportSummary {
                job_id: job_id.to_string(),
                succeeded: 0,
                skipped: 0,
                failed: items.len(),
                canceled: false,
                items,
            };
        }
    };

    let media_dir = root.join("media");

    // 空间预检：按文件总大小预留 1.2 倍余量，不足时整批拒绝，不留下半成品。
    let required_bytes: u64 = candidates
        .iter()
        .map(|candidate| {
            let media_size = fs::metadata(&candidate.media)
                .map(|meta| meta.len())
                .unwrap_or(0);
            let subtitle_size = candidate
                .subtitle
                .as_ref()
                .and_then(|path| fs::metadata(path).ok())
                .map(|meta| meta.len())
                .unwrap_or(0);
            media_size + subtitle_size
        })
        .sum();
    let required_with_margin = (required_bytes as f64 * 1.2).ceil() as u64;

    if let Ok(available) = fs2::available_space(root) {
        if required_with_margin > available {
            let reason = format!(
                "空间不足：需要 {}，可用 {}",
                format_size(required_with_margin),
                format_size(available)
            );
            for candidate in &candidates {
                items.push(failed_item(&candidate.media, reason.clone()));
            }
            return ImportSummary {
                job_id: job_id.to_string(),
                succeeded: 0,
                skipped: 0,
                failed: items.len(),
                canceled: false,
                items,
            };
        }
    }

    let mut canceled = false;

    for (offset, candidate) in candidates.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            canceled = true;
            break;
        }

        let index = offset + 1;
        let result = import_one(
            app,
            &conn,
            &media_dir,
            job_id,
            cancel,
            candidate,
            index,
            total,
        );

        match result {
            Outcome::Imported {
                media_id,
                subtitle_paired,
            } => items.push(ImportItemResult {
                file_name: file_name_of(&candidate.media),
                status: "ok".into(),
                reason: None,
                media_id: Some(media_id),
                subtitle_paired,
            }),
            Outcome::Skipped(reason) => items.push(ImportItemResult {
                file_name: file_name_of(&candidate.media),
                status: "skipped".into(),
                reason: Some(reason),
                media_id: None,
                subtitle_paired: false,
            }),
            Outcome::Failed(reason) => items.push(ImportItemResult {
                file_name: file_name_of(&candidate.media),
                status: "failed".into(),
                reason: Some(reason),
                media_id: None,
                subtitle_paired: false,
            }),
            Outcome::Canceled => {
                canceled = true;
                break;
            }
        }
    }

    let succeeded = items.iter().filter(|item| item.status == "ok").count();
    let skipped = items.iter().filter(|item| item.status == "skipped").count();
    let failed = items.iter().filter(|item| item.status == "failed").count();

    ImportSummary {
        job_id: job_id.to_string(),
        succeeded,
        skipped,
        failed,
        canceled,
        items,
    }
}

#[tauri::command]
pub fn import_start(
    app: AppHandle,
    db: State<'_, Db>,
    state: State<'_, ImportState>,
    paths: Vec<String>,
) -> Result<String, AppError> {
    if paths.is_empty() {
        return Err(AppError::invalid("没有选择任何文件"));
    }

    let job_id = Uuid::new_v4().to_string();
    let cancel = Arc::new(AtomicBool::new(false));
    let jobs = state.jobs.clone();
    let root = db.root.clone();
    let path_list = paths.clone();

    if let Ok(mut map) = jobs.lock() {
        map.insert(job_id.clone(), cancel.clone());
    }

    let app_handle = app.clone();
    let job_for_thread = job_id.clone();

    std::thread::spawn(move || {
        let summary = run_import(&app_handle, &root, &path_list, &job_for_thread, &cancel);
        if let Ok(mut map) = jobs.lock() {
            map.remove(&job_for_thread);
        }
        let _ = app_handle.emit("import://done", summary);
    });

    Ok(job_id)
}

#[tauri::command]
pub fn import_cancel(
    state: State<'_, ImportState>,
    job_id: String,
) -> Result<(), AppError> {
    if let Ok(map) = state.jobs.lock() {
        if let Some(flag) = map.get(&job_id) {
            flag.store(true, Ordering::SeqCst);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("echoloop-{tag}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn expands_directory_and_pairs_subtitle_by_stem() {
        let dir = temp_dir("expand");
        fs::write(dir.join("lesson01.mp4"), b"video").unwrap();
        fs::write(dir.join("lesson01.srt"), b"1").unwrap();
        fs::write(dir.join("podcast.mp3"), b"audio").unwrap();

        let mut failed = Vec::new();
        let candidates = expand(&[dir.display().to_string()], &mut failed);

        assert_eq!(candidates.len(), 2);
        assert!(failed.is_empty());

        let lesson = candidates
            .iter()
            .find(|c| c.media.file_name().unwrap() == "lesson01.mp4")
            .unwrap();
        assert_eq!(
            lesson.subtitle.as_ref().unwrap().file_name().unwrap(),
            "lesson01.srt"
        );

        let podcast = candidates
            .iter()
            .find(|c| c.media.file_name().unwrap() == "podcast.mp3")
            .unwrap();
        assert!(podcast.subtitle.is_none());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rejects_subtitle_without_media_and_unknown_extension() {
        let dir = temp_dir("reject");
        let srt = dir.join("lonely.srt");
        let doc = dir.join("notes.docx");
        fs::write(&srt, b"1").unwrap();
        fs::write(&doc, b"x").unwrap();

        let mut failed = Vec::new();
        let candidates = expand(
            &[srt.display().to_string(), doc.display().to_string()],
            &mut failed,
        );

        assert!(candidates.is_empty());
        assert_eq!(failed.len(), 2);
        assert!(failed[0].reason.as_deref().unwrap().contains("一起导入"));
        assert_eq!(failed[1].reason.as_deref().unwrap(), "不支持的格式");

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn hashes_file_and_respects_cancel() {
        let dir = temp_dir("hash");
        let file = dir.join("a.mp4");
        fs::write(&file, vec![7u8; 4096]).unwrap();

        let cancel = AtomicBool::new(false);
        let hash = hash_file(&file, &cancel, |_| {}).unwrap().unwrap();
        assert_eq!(hash.len(), 16);

        cancel.store(true, Ordering::SeqCst);
        assert!(hash_file(&file, &cancel, |_| {}).unwrap().is_none());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rejects_incomplete_download_and_empty_file() {
        let dir = temp_dir("validate");
        let part = dir.join("b.mp4.part");
        let empty = dir.join("a.mp3");
        fs::write(&part, b"partial").unwrap();
        fs::write(&empty, b"").unwrap();

        let mut failed = Vec::new();
        let candidates = expand(
            &[part.display().to_string(), empty.display().to_string()],
            &mut failed,
        );
        assert_eq!(candidates.len(), 1);
        assert_eq!(failed.len(), 1);
        assert!(failed[0]
            .reason
            .as_deref()
            .unwrap()
            .contains("尚未下载完成"));

        let root = temp_dir("validate-lib");
        fs::create_dir_all(root.join("media")).unwrap();
        let conn = db::open(&root.join("echoloop.db")).unwrap();
        let cancel = AtomicBool::new(false);

        match import_candidate(&conn, &root.join("media"), &cancel, &candidates[0], |_, _, _| {}) {
            Outcome::Failed(reason) => assert!(reason.contains("文件为空")),
            _ => panic!("expected empty file to fail"),
        }

        drop(conn);
        fs::remove_dir_all(&root).unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn imports_media_and_subtitle_with_ascii_copy_names() {
        let root = temp_dir("library");
        let media_dir = root.join("media");
        fs::create_dir_all(&media_dir).unwrap();
        let conn = db::open(&root.join("echoloop.db")).unwrap();

        let source_dir = temp_dir("source");
        let media = source_dir.join("第1课 (1).mp4");
        let subtitle = source_dir.join("第1课 (1).srt");
        fs::write(&media, vec![1u8; 2048]).unwrap();
        fs::write(
            &subtitle,
            b"1\n00:00:00,000 --> 00:00:01,000\nhello\n",
        )
        .unwrap();

        let candidate = Candidate {
            media: media.clone(),
            subtitle: Some(subtitle.clone()),
        };
        let cancel = AtomicBool::new(false);

        let media_id = match import_candidate(&conn, &media_dir, &cancel, &candidate, |_, _, _| {}) {
            Outcome::Imported {
                media_id,
                subtitle_paired,
            } => {
                assert!(subtitle_paired);
                media_id
            }
            _ => panic!("expected import success"),
        };

        let (title, file_name, path): (String, String, String) = conn
            .query_row(
                "SELECT title, file_name, path FROM media WHERE id = ?1",
                [&media_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(title, "第1课 (1)");
        assert_eq!(file_name, "第1课 (1).mp4");
        assert!(path.starts_with("media/"));
        assert!(path.is_ascii(), "副本路径必须是纯 ASCII：{path}");

        let (sub_path, sub_format, line_count): (String, String, i64) = conn
            .query_row(
                "SELECT path, format, line_count FROM subtitle WHERE media_id = ?1",
                [&media_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert!(sub_path.is_ascii());
        assert_eq!(sub_format, "srt");
        assert_eq!(line_count, 1);

        // 句子必须在导入时就写进 cue 表，播放页才拿得到。
        let cue_text: String = conn
            .query_row(
                "SELECT c.text FROM cue c JOIN subtitle s ON s.id = c.subtitle_id \
                 WHERE s.media_id = ?1",
                [&media_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(cue_text, "hello");

        let copies: Vec<String> = fs::read_dir(&media_dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(copies.len(), 2);
        assert!(copies.iter().all(|name| name.is_ascii()));

        // 再导入一次同一文件 → 按哈希判重跳过。
        let again = import_candidate(&conn, &media_dir, &cancel, &candidate, |_, _, _| {});
        match again {
            Outcome::Skipped(reason) => assert!(reason.contains("已存在")),
            _ => panic!("expected duplicate to be skipped"),
        }

        drop(conn);
        fs::remove_dir_all(&root).unwrap();
        fs::remove_dir_all(&source_dir).unwrap();
    }
}