import { call } from "./client";
import type { MediaRow } from "./types";

export const mediaApi = {
  list: () => call<MediaRow[]>("media_list"),
  get: (id: string) => call<MediaRow>("media_get", { id }),
};