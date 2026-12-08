/** 格式兼容性：`ok` 可播放 / `maybe` 可能无法播放 / `no` 当前系统无法播放。 */
export type PlayStatus = "ok" | "maybe" | "no";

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
  playStatus: PlayStatus | null;
  subtitleId: string | null;
  subtitleLineCount: number | null;
  /** 素材标签，按名称排序；一个素材可以有多个。 */
  tags: string[];
}

/** 标签 + 关联素材数。 */
export interface TagRow {
  id: string;
  name: string;
  mediaCount: number;
}

/** 收藏条目上挂的标签。 */
export interface CollectionTagRef {
  id: string;
  name: string;
}

/** 收藏夹列表的一行。 */
export interface CollectionRow {
  id: number;
  mediaId: string;
  subtitleId: string;
  cueIndex: number;
  startMs: number;
  endMs: number;
  sentenceText: string;
  createdAt: number;
  /** 来自 media 表，素材改名后会跟着变。 */
  mediaFileName: string;
  mediaTitle: string;
  tags: CollectionTagRef[];
}

/** 来源筛选下拉项。 */
export interface CollectionSource {
  mediaId: string;
  fileName: string;
  title: string;
  count: number;
}

/** 标签筛选下拉项。 */
export interface CollectionTagCount {
  id: string;
  name: string;
  count: number;
}

/** 收藏 / 取消收藏的结果。 */
export interface CollectionToggleResult {
  collected: boolean;
  id: number | null;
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

/** 字幕单句：只含渲染必需字段，10 万句时也能控制传输体积。 */
export interface CueRow {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface SubtitleLoadResult {
  subtitle: SubtitleRow;
  count: number;
  /** 解码后出现异常字符，提示用户可能需要切换编码。 */
  suspect: boolean;
}

export interface AppPaths {
  dataDir: string;
  dbPath: string;
  mediaDir: string;
  cacheDir: string;
}

export interface StorageInfo {
  mediaBytes: number;
  cacheBytes: number;
  totalBytes: number;
  dataDir: string;
  mediaDir: string;
  cacheDir: string;
  /** 安装默认的数据目录，用于「恢复默认」提示。 */
  defaultDataDir: string;
  /** 当前是否已切到自定义目录。 */
  isCustomDir: boolean;
}