import { listen } from "@tauri-apps/api/event";
import { call } from "./client";

export interface ImportProgress {
  jobId: string;
  fileName: string;
  index: number;
  total: number;
  copiedBytes: number;
  totalBytes: number;
  phase: "hashing" | "copying" | "done" | string;
}

export interface ImportItemResult {
  fileName: string;
  status: "ok" | "skipped" | "failed" | string;
  reason: string | null;
  mediaId: string | null;
  subtitlePaired: boolean;
}

export interface ImportSummary {
  jobId: string;
  succeeded: number;
  skipped: number;
  failed: number;
  canceled: boolean;
  items: ImportItemResult[];
}

export const importApi = {
  start: (paths: string[]) => call<string>("import_start", { paths }),
  cancel: (jobId: string) => call<void>("import_cancel", { jobId }),
  onProgress: (handler: (progress: ImportProgress) => void) =>
    listen<ImportProgress>("import://progress", (event) =>
      handler(event.payload),
    ),
  onDone: (handler: (summary: ImportSummary) => void) =>
    listen<ImportSummary>("import://done", (event) => handler(event.payload)),
};