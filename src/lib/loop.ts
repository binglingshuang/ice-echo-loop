import type { CueRow } from "../api";

/** 循环模式四态：不循环 / 整段 / 单句 / A-B 段。 */
export type LoopMode = "none" | "all" | "sentence" | "ab";

export const LOOP_MODES: LoopMode[] = ["none", "all", "sentence", "ab"];

export const LOOP_LABEL: Record<LoopMode, string> = {
  none: "不循环",
  all: "整段循环",
  sentence: "单句循环",
  ab: "A-B 循环",
};

/** 循环模式的一句话说明，切换时的浮层提示直接用。 */
export const LOOP_HINT: Record<LoopMode, string> = {
  none: "播放到结尾后停止",
  all: "播放到结尾自动回到开头",
  sentence: "当前句反复播放，句末留白",
  ab: "只在 A、B 两点之间反复",
};

export function parseLoopMode(value: string | null | undefined): LoopMode {
  return LOOP_MODES.includes(value as LoopMode) ? (value as LoopMode) : "none";
}

export function nextLoopMode(mode: LoopMode): LoopMode {
  return LOOP_MODES[(LOOP_MODES.indexOf(mode) + 1) % LOOP_MODES.length];
}

/** 11 档预设，配合 0.05 微调覆盖 0.5×–2.0×。 */
export const SPEED_PRESETS = [
  0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2,
];

export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2;

export function clampSpeed(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, value)) * 100) / 100;
}

/** 1 → 1.0×、0.75 → 0.75×、1.1 → 1.1×；去掉多余的 0 但保留一位小数。 */
export function formatSpeed(value: number): string {
  const fixed = clampSpeed(value).toFixed(2).replace(/0$/, "");
  return `${fixed}×`;
}

export interface SnapResult {
  ms: number;
  /** 命中的边界类型，没吸附时为 null。 */
  edge: "start" | "end" | null;
}

/**
 * 把时间点吸附到最近的句子边界（起点或终点）。
 * 超过 `tolerance` 毫秒视为用户有意落在句中，原样返回。
 */
export function snapToCueBoundary(
  cues: CueRow[],
  ms: number,
  offsetMs = 0,
  tolerance = 500,
): SnapResult {
  let best: SnapResult = { ms, edge: null };
  let bestDistance = tolerance;

  for (const cue of cues) {
    const start = cue.startMs + offsetMs;
    const end = cue.endMs + offsetMs;
    const startDistance = Math.abs(ms - start);
    if (startDistance <= bestDistance) {
      bestDistance = startDistance;
      best = { ms: Math.max(0, start), edge: "start" };
    }
    const endDistance = Math.abs(ms - end);
    if (endDistance <= bestDistance) {
      bestDistance = endDistance;
      best = { ms: Math.max(0, end), edge: "end" };
    }
  }

  return best;
}