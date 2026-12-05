mod commands;
mod db;
mod error;
mod import;
mod models;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            let db = db::init(app.handle())?;
            app.manage(db);
            app.manage(import::ImportState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::media_list,
            commands::media_get,
            commands::media_set_meta,
            commands::media_counts,
            commands::subtitle_get_by_media,
            commands::pref_all,
            commands::pref_set,
            commands::fs_app_paths,
            import::import_start,
            import::import_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}