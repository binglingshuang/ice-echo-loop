import { call } from "./client";
import type { AppPaths, StorageInfo } from "./types";

export const fsApi = {
  appPaths: () => call<AppPaths>("fs_app_paths"),
  /** 素材副本 / 缓存 / 合计占用与数据目录路径。 */
  storageInfo: () => call<StorageInfo>("storage_info"),
  /** 清空缓存目录，返回释放的字节数。 */
  clearCache: () => call<number>("cache_clear"),
  /** 清理全部已导入素材（副本 + 字幕 + 库内记录），返回释放的字节数。 */
  clearMedia: () => call<number>("media_clear_all"),
  /** 用资源管理器打开应用数据目录。 */
  openDataDir: () => call<void>("fs_open_data_dir"),
  /** 切换数据目录（切换后为全新空数据，需重启生效）。 */
  setDataDir: (path: string) => call<void>("storage_set_dir", { path }),
  /** 恢复默认数据目录，同样从空数据重新开始。 */
  resetDataDir: () => call<void>("storage_reset_dir"),
  /** 重启应用，让新的数据目录生效。 */
  restartApp: () => call<void>("app_restart"),
};