import type { CueRow } from "../api/types";

/**
 * 找当前时间所在的句子：最后一个 `startMs <= ms` 的句子。
 * 句子之间有空隙时仍高亮上一条，避免播放时高亮闪烁。
 */
export function findCueIndex(cues: CueRow[], ms: number): number {
  let low = 0;
  let high = cues.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (cues[mid].startMs <= ms) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

/**
 * 带字幕偏移的当前句：正偏移表示字幕整体延后出现，
 * 因此用「播放时间 - 偏移」去和句子的原时间轴比较。
 */
export function findCueIndexAt(
  cues: CueRow[],
  ms: number,
  offsetMs = 0,
): number {
  return findCueIndex(cues, ms - offsetMs);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** 句时间戳：`mm:ss.d`，超过 1 小时用 `h:mm:ss.d`。 */
export function formatCueTime(ms: number): string {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const hours = Math.floor(tenths / 36000);
  const minutes = Math.floor((tenths % 36000) / 600);
  const seconds = Math.floor((tenths % 600) / 10);
  const dot = tenths % 10;
  const base = `${pad(minutes)}:${pad(seconds)}.${dot}`;
  return hours > 0 ? `${hours}:${base}` : base;
}

/** 偏移量显示：`+0.5s` / `-1.0s` / `0.0s`（0.1s 步进）。 */
export function formatOffset(ms: number): string {
  const value = Math.round(ms / 100) / 10;
  if (Object.is(value, -0) || value === 0) {
    return "0.0s";
  }
  return `${value > 0 ? "+" : "-"}${Math.abs(value).toFixed(1)}s`;
}