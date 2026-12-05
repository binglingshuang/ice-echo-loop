mod commands;
mod db;
mod error;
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
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::media_list,
            commands::media_get,
            commands::subtitle_get_by_media,
            commands::pref_all,
            commands::pref_set,
            commands::fs_app_paths,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}