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

let systemListenerBound = false;

/** 启动时跟随系统；偏好设置（D-38）接管后替换为读写 preference。 */
export function initTheme(): void {
  applyTheme("system");
  if (systemListenerBound) {
    return;
  }
  systemListenerBound = true;
  window
    .matchMedia("(prefers-color-scheme: light)")
    .addEventListener("change", () => {
      // 只有仍处于「跟随系统」时才自动切换；显式深/浅色由设置页写入。
      if (!document.documentElement.dataset.themePinned) {
        applyTheme("system");
      }
    });
}

/** 预览页用：显式切换时记录 pinned，避免系统监听覆盖。 */
export function previewTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === "system") {
    delete document.documentElement.dataset.themePinned;
    return applyTheme("system");
  }
  document.documentElement.dataset.themePinned = "1";
  return applyTheme(pref);
}