import { call } from "./client";
import type { AppPaths, StorageInfo } from "./types";

export const fsApi = {
  appPaths: () => call<AppPaths>("fs_app_paths"),
  /** 素材副本 / 缓存 / 合计占用与数据目录路径。 */
  storageInfo: () => call<StorageInfo>("storage_info"),
  /** 清空缓存目录，返回释放的字节数。 */
  clearCache: () => call<number>("cache_clear"),
  /** 用资源管理器打开应用数据目录。 */
  openDataDir: () => call<void>("fs_open_data_dir"),
};