export interface MediaRow {
  id: string;
  title: string;
  fileName: string;
  path: string;
  sourcePath: string | null;
  hash: string | null;
  type: "audio" | "video";
  durationMs: number | null;
  size: number;
  width: number | null;
  height: number | null;
  addedAt: number;
  lastPlayedAt: number | null;
  lastPositionMs: number;
  lastCueIndex: number | null;
  metaFailed: boolean;
  missing: boolean;
  subtitleId: string | null;
  subtitleLineCount: number | null;
}

export interface MediaCounts {
  total: number;
  recent: number;
  unmatched: number;
  bytes: number;
}

export interface SubtitleRow {
  id: string;
  mediaId: string;
  path: string;
  format: string;
  encoding: string | null;
  offsetMs: number;
  lineCount: number;
}

export interface AppPaths {
  dataDir: string;
  dbPath: string;
  mediaDir: string;
  cacheDir: string;
}