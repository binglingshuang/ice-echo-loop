import { call } from "./client";
import type { MediaCounts, MediaRow, PlayStatus } from "./types";

export interface MediaMetaInput {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  metaFailed: boolean;
}

export const mediaApi = {
  list: () => call<MediaRow[]>("media_list"),
  get: (id: string) => call<MediaRow>("media_get", { id }),
  counts: () => call<MediaCounts>("media_counts"),
  setMeta: (id: string, meta: MediaMetaInput) =>
    call<void>("media_set_meta", { id, ...meta }),
  rename: (id: string, title: string) =>
    call<void>("media_rename", { id, title }),
  /** 写播放位置与当前句序号，同时刷新最近播放时间。 */
  setProgress: (id: string, positionMs: number, cueIndex: number | null) =>
    call<void>("media_set_progress", {
      id,
      positionMs: Math.max(0, Math.round(positionMs)),
      cueIndex,
    }),
  remove: (id: string) => call<void>("media_remove", { id }),
  trash: (id: string) => call<void>("media_trash", { id }),
  /** 进入播放页前校验副本，返回 true 表示可用。 */
  check: (id: string) => call<boolean>("media_check", { id }),
  /** 用重新选择的原始文件恢复副本（文件名、大小、内容需与记录一致）。 */
  reimport: (id: string, source: string) =>
    call<void>("media_reimport", { id, source }),
  /** 记录格式兼容性探测结果。 */
  setPlayStatus: (id: string, status: PlayStatus) =>
    call<void>("media_set_play_status", { id, status }),
  /** 用系统默认播放器打开库内副本。 */
  openExternal: (id: string) => call<void>("media_open_external", { id }),
};