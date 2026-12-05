import { call } from "./client";
import type { SubtitleRow } from "./types";

export const subtitleApi = {
  getByMedia: (mediaId: string) =>
    call<SubtitleRow | null>("subtitle_get_by_media", { mediaId }),
};