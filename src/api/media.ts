import { call } from "./client";
import type { MediaCounts, MediaRow } from "./types";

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
};