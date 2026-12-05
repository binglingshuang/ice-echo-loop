import { call } from "./client";
import type { CueRow, SubtitleLoadResult, SubtitleRow } from "./types";

export const subtitleApi = {
  getByMedia: (mediaId: string) =>
    call<SubtitleRow | null>("subtitle_get_by_media", { mediaId }),
  /** 读取全部句子；数量到 10 万级时也只返回渲染必需字段。 */
  cues: (mediaId: string) => call<CueRow[]>("subtitle_cues", { mediaId }),
  /** 选择本地字幕文件并绑定到素材；已存在字幕时只替换绑定。 */
  importFile: (mediaId: string, source: string, encoding?: string | null) =>
    call<SubtitleLoadResult>("subtitle_import", {
      mediaId,
      source,
      encoding: encoding ?? null,
    }),
  /** 手动切换编码后重新解析；`null` 表示回到自动识别。 */
  setEncoding: (mediaId: string, encoding: string | null) =>
    call<SubtitleLoadResult>("subtitle_set_encoding", { mediaId, encoding }),
};