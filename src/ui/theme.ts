export type ThemePreference = "system" | "dark" | "light";
export type ResolvedTheme = "dark" | "light";

export function resolveTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === "dark" || pref === "light") {
    return pref;
  }
  return window.matchMedia("(prefers-color-scheme: light)").matches
    ? "light"
    : "dark";
}

/** 写入 `data-theme`，所有令牌随切换即时生效。 */
export function applyTheme(pref: ThemePreference): ResolvedTheme {
  const theme = resolveTheme(pref);
  document.documentElement.dataset.theme = theme;
  return theme;
}

export function parseThemePreference(raw: unknown): ThemePreference {
  return raw === "dark" || raw === "light" ? raw : "system";
}

let systemWatcherBound = false;

/**
 * 监听系统外观变化。回调里由调用方决定是否跟随，
 * 因此用户手选深色 / 浅色后不会被系统切换覆盖。
 */
export function watchSystemTheme(onChange: () => void): void {
  if (systemWatcherBound) {
    return;
  }
  systemWatcherBound = true;
  window
    .matchMedia("(prefers-color-scheme: light)")
    .addEventListener("change", onChange);
}

/** 预览页用：直接按指定偏好渲染，不写库。 */
export function previewTheme(pref: ThemePreference): ResolvedTheme {
  return applyTheme(pref);
}