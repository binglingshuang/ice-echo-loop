mod commands;
mod db;
mod error;
mod import;
mod models;
mod subtitle;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            let db = db::init(app.handle())?;
            // 启动时先做一次副本校验，缺失的素材在首屏就是红标。
            if let Ok(guard) = db.conn.lock() {
                if let Err(error) = commands::refresh_missing(&guard, &db.root) {
                    eprintln!("[startup] 副本校验失败：{error}");
                }
            }
            app.manage(db);
            app.manage(import::ImportState::default());
            Ok(())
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
            commands::fs_open_data_dir,
            import::import_start,
            import::import_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}