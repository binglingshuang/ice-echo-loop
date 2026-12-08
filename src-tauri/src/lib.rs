mod commands;
mod db;
mod error;
mod import;
mod models;
mod subtitle;
mod window_state;

use tauri::{Manager, WebviewWindow, WindowEvent};
use window_state::{Geometry, WindowMemory};

/// 把当前窗口几何写进 `window_state`（关闭前调用一次）。
fn persist_window(window: &WebviewWindow) {
    let Some(memory) = window.try_state::<WindowMemory>() else {
        return;
    };
    let Some(db) = window.try_state::<db::Db>() else {
        return;
    };
    let geometry = memory
        .snapshot()
        .or_else(|| window_state::capture(window));
    let Some(geometry) = geometry else {
        return;
    };
    match db.conn.lock() {
        Ok(conn) => {
            if let Err(error) = db::save_window_state(&conn, &geometry.to_json()) {
                eprintln!("[window] 保存窗口位置失败：{error}");
            }
        }
        Err(_) => eprintln!("[window] 数据库连接不可用，跳过窗口位置保存"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            let db = db::init(app.handle())?;
            // 数据目录可以切到自定义位置（D-46），资源协议的范围要跟着放行，
            // 否则换盘后播放器拿不到素材副本。
            if let Err(error) = app.asset_protocol_scope().allow_directory(db.media_dir(), true) {
                eprintln!("[asset-scope] 放行素材目录失败：{error}");
            }
            // 启动时先做一次副本校验，缺失的素材在首屏就是红标。
            if let Ok(guard) = db.conn.lock() {
                if let Err(error) = commands::refresh_missing(&guard, &db.root) {
                    eprintln!("[startup] 副本校验失败：{error}");
                }
                // 老版本导入的同名字幕只有 subtitle 行没有句子，这里补齐。
                match commands::repair_imported_subtitles(&guard, &db.root) {
                    Ok(0) => {}
                    Ok(count) => eprintln!("[startup] 已补齐 {count} 条导入字幕的句子"),
                    Err(error) => eprintln!("[startup] 字幕修复失败：{error}"),
                }
            }

            // 窗口默认隐藏（tauri.conf.json 的 visible=false），这里先恢复上次的
            // 位置尺寸再显示，避免启动时先在屏幕中间闪一下（D-43）。
            let memory = WindowMemory::default();
            if let Some(window) = app.get_webview_window("main") {
                let saved = db
                    .conn
                    .lock()
                    .ok()
                    .and_then(|conn| db::load_window_state(&conn).ok().flatten())
                    .and_then(|raw| Geometry::from_json(&raw));

                match saved {
                    Some(geometry) => {
                        // 内存里记「实际生效」的几何：越界回退或尺寸夹紧后，
                        // 下次关闭写回的就是屏幕上真实的位置。
                        match window_state::apply(&window, geometry) {
                            Ok(effective) => memory.seed(effective),
                            Err(error) => {
                                eprintln!("[window] 恢复窗口位置失败：{error}");
                                if let Some(current) = window_state::capture(&window) {
                                    memory.seed(current);
                                }
                            }
                        }
                    }
                    None => {
                        // 首次启动：以配置里的 1280×800 居中尺寸作为初始记录。
                        if let Some(geometry) = window_state::capture(&window) {
                            memory.seed(geometry);
                        }
                    }
                }

                if let Err(error) = window.show() {
                    eprintln!("[window] 显示主窗口失败：{error}");
                }
            } else {
                // 拿不到 main 标签时兜底显示，避免 visible=false 把窗口藏死。
                for (_, window) in app.webview_windows() {
                    let _ = window.show();
                }
            }

            app.manage(db);
            app.manage(memory);
            app.manage(import::ImportState::default());
            Ok(())
        })
        .on_window_event(|window, event| {
            let Some(webview) = window.app_handle().get_webview_window(window.label()) else {
                return;
            };
            match event {
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    if let Some(memory) = webview.try_state::<WindowMemory>() {
                        memory.remember(&webview);
                    }
                }
                WindowEvent::ScaleFactorChanged { .. } => {
                    if let Some(memory) = webview.try_state::<WindowMemory>() {
                        memory.remember(&webview);
                    }
                }
                WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                    persist_window(&webview);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::media_list,
            commands::media_get,
            commands::media_set_meta,
            commands::media_set_play_status,
            commands::media_open_external,
            commands::media_counts,
            commands::media_rename,
            commands::media_set_progress,
            commands::media_remove,
            commands::media_trash,
            commands::media_check,
            commands::media_reimport,
            commands::tag_list,
            commands::media_set_tags,
            commands::tag_delete,
            commands::collection_toggle,
            commands::collection_collected_cues,
            commands::collection_list,
            commands::collection_sources,
            commands::collection_tags,
            commands::collection_count,
            commands::collection_update_tags,
            commands::collection_delete,
            commands::subtitle_get_by_media,
            commands::subtitle_cues,
            commands::subtitle_import,
            commands::subtitle_set_encoding,
            commands::pref_all,
            commands::pref_set,
            commands::pref_reset,
            commands::fs_app_paths,
            commands::storage_info,
            commands::cache_clear,
            commands::media_clear_all,
            commands::fs_open_data_dir,
            commands::storage_set_dir,
            commands::storage_reset_dir,
            commands::app_restart,
            import::import_start,
            import::import_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}