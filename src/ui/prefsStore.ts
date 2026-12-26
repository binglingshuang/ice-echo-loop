import { create } from "zustand";
import { prefApi } from "../api/prefs";
import { applyTheme, parseThemePreference, watchSystemTheme } from "./theme";

/**
 * 偏好统一读写（D-40）：
 * - 启动时一次读入 store，切换页面不再读库；
 * - 写入 300ms 去抖，连续拖动滑块只落库一次；
 * - 非法值回退默认值并打警告日志，非法数据不会传到界面。
 */

export type PrefKey =
  | "playback.speed"
  | "playback.loop_mode"
  | "playback.remember_position"
  | "playback.sentence_gap_ms"
  | "subtitle.show"
  | "subtitle.encoding"
  | "subtitle.offset_ms"
  | "subtitle.auto_follow"
  | "subtitle.drawer_collapse_on_tap"
  | "subtitle.font_size"
  | "appearance.theme"
  | "library.filter"
  | "library.sort"
  | "player.subtitle_width"
  | "translate.url_template";

interface PrefSpec {
  fallback: string;
  /** 返回规范化后的值；`null` 表示无法解析，调用方回退默认值。 */
  normalize: (raw: string) => string | null;
}

function numberSpec(
  fallback: string,
  min: number,
  max: number,
  round: (value: number) => number,
): PrefSpec {
  return {
    fallback,
    normalize: (raw) => {
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        return null;
      }
      return String(round(Math.min(max, Math.max(min, value))));
    },
  };
}

const boolSpec = (fallback: string): PrefSpec => ({
  fallback,
  normalize: (raw) => (raw === "true" || raw === "false" ? raw : null),
});

const enumSpec = (fallback: string, values: string[]): PrefSpec => ({
  fallback,
  normalize: (raw) => (values.includes(raw) ? raw : null),
});

/**
 * 文本型偏好（如翻译网址模板）：
 * 只裁剪空白并限制长度，不在这里校验协议——用户敲到一半的半截网址
 * 一旦被判定非法就会回退成默认值，输入框会自己清空。协议合法性在
 * 真正要用它拼地址时判定（见 `lib/translate.ts`）。
 */
const textSpec = (max: number): PrefSpec => ({
  fallback: "",
  normalize: (raw) => raw.replace(/\s+/g, "").slice(0, max),
});

const SPEED_STEP = (value: number) => Math.round(value * 100) / 100;
const HUNDRED_MS = (value: number) => Math.round(value / 100) * 100;
const FIFTY_MS = (value: number) => Math.round(value / 50) * 50;

export const PREF_SPECS: Record<PrefKey, PrefSpec> = {
  "playback.speed": numberSpec("1.0", 0.5, 2, SPEED_STEP),
  "playback.loop_mode": enumSpec("none", ["none", "all", "sentence", "ab"]),
  "playback.remember_position": boolSpec("true"),
  "playback.sentence_gap_ms": numberSpec("200", 0, 500, FIFTY_MS),
  "subtitle.show": boolSpec("true"),
  "subtitle.encoding": enumSpec("auto", ["auto", "utf-8", "gbk"]),
  "subtitle.offset_ms": numberSpec("0", -10000, 10000, HUNDRED_MS),
  "subtitle.auto_follow": boolSpec("true"),
  "subtitle.drawer_collapse_on_tap": boolSpec("true"),
  "subtitle.font_size": enumSpec("medium", ["small", "medium", "large"]),
  "appearance.theme": enumSpec("system", ["system", "dark", "light"]),
  "library.filter": enumSpec("all", ["all", "video", "audio"]),
  "library.sort": enumSpec("recent", ["recent", "added", "name", "duration"]),
  "player.subtitle_width": numberSpec("360", 280, 560, (value) =>
    Math.round(value),
  ),
  "translate.url_template": textSpec(600),
};

const PREF_KEYS = Object.keys(PREF_SPECS) as PrefKey[];

type PrefValues = Record<PrefKey, string>;

function defaults(): PrefValues {
  const values = {} as PrefValues;
  for (const key of PREF_KEYS) {
    values[key] = PREF_SPECS[key].fallback;
  }
  return values;
}

function normalize(key: PrefKey, raw: string): string | null {
  return PREF_SPECS[key].normalize(raw);
}

interface PrefsState {
  values: PrefValues;
  loaded: boolean;
}

export const usePrefsStore = create<PrefsState>(() => ({
  values: defaults(),
  loaded: false,
}));

export function getPref(key: PrefKey): string {
  return usePrefsStore.getState().values[key];
}

/** 组件内订阅单项偏好，值变化时自动重渲染。 */
export function usePref(key: PrefKey): string {
  return usePrefsStore((state) => state.values[key]);
}

function applyThemePreference(values: PrefValues) {
  applyTheme(parseThemePreference(values["appearance.theme"]));
}

// ---------- 写入队列：300ms 去抖 ----------

const WRITE_DEBOUNCE_MS = 300;
let pending: Partial<Record<PrefKey, string>> = {};
let flushTimer: number | null = null;

function scheduleFlush() {
  if (flushTimer != null) {
    window.clearTimeout(flushTimer);
  }
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void flushPrefs();
  }, WRITE_DEBOUNCE_MS);
}

/** 立即落库（重置、页面卸载前调用）；返回实际写入的条数。 */
export async function flushPrefs(): Promise<number> {
  const batch = pending;
  pending = {};
  const entries = Object.entries(batch) as [PrefKey, string][];
  let written = 0;
  for (const [key, value] of entries) {
    try {
      await prefApi.set(key, value);
      written += 1;
      console.debug(`[prefs] 写库 ${key}=${value}`);
    } catch {
      // 错误提示已由 api 层统一弹出。
    }
  }
  return written;
}

export function setPref(key: PrefKey, value: string) {
  const next = normalize(key, value) ?? PREF_SPECS[key].fallback;
  const { values } = usePrefsStore.getState();
  if (values[key] === next) {
    return;
  }
  const merged = { ...values, [key]: next };
  usePrefsStore.setState({ values: merged });
  if (key === "appearance.theme") {
    applyThemePreference(merged);
  }
  pending[key] = next;
  scheduleFlush();
}

// ---------- 启动加载 ----------

let loadPromise: Promise<void> | null = null;

/** 启动时调用一次；重复调用复用同一个 Promise，不会重复读库。 */
export function loadPrefs(): Promise<void> {
  if (loadPromise) {
    return loadPromise;
  }
  loadPromise = (async () => {
    let stored: Record<string, string> = {};
    try {
      stored = await prefApi.all();
    } catch {
      stored = {};
    }

    const values = defaults();
    const fixes: [PrefKey, string][] = [];

    for (const key of PREF_KEYS) {
      const raw = stored[key];
      if (raw === undefined) {
        // 老版本库缺项时补默认值，不额外告警。
        continue;
      }
      const normalized = normalize(key, raw);
      if (normalized === null) {
        console.warn(
          `[prefs] 偏好 ${key} 的值「${raw}」非法，已回退为默认值 ${PREF_SPECS[key].fallback}`,
        );
        fixes.push([key, PREF_SPECS[key].fallback]);
        continue;
      }
      values[key] = normalized;
      if (normalized !== raw) {
        console.warn(
          `[prefs] 偏好 ${key} 的值「${raw}」不规范，已修正为 ${normalized}`,
        );
        fixes.push([key, normalized]);
      }
    }

    usePrefsStore.setState({ values, loaded: true });
    applyThemePreference(values);
    watchSystemTheme(() => {
      // 只有仍处于「跟随系统」时才响应系统切换。
      applyThemePreference(usePrefsStore.getState().values);
    });

    for (const [key, value] of fixes) {
      try {
        await prefApi.set(key, value);
      } catch {
        // 修正写入失败不影响本次启动的界面值。
      }
    }
  })();
  return loadPromise;
}

/** 重置全部偏好：写库 + 更新 store + 立即应用主题。 */
export async function resetPrefs(): Promise<void> {
  if (flushTimer != null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  pending = {};
  const stored = await prefApi.reset();
  const values = defaults();
  for (const key of PREF_KEYS) {
    const raw = stored[key];
    if (raw === undefined) {
      continue;
    }
    values[key] = normalize(key, raw) ?? PREF_SPECS[key].fallback;
  }
  usePrefsStore.setState({ values });
  applyThemePreference(values);
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    void flushPrefs();
  });
}