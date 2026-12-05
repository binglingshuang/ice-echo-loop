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