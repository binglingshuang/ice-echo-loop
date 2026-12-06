/**
 * 平台判定 + Android 原生桥。
 * MainActivity 通过 addJavascriptInterface 注入 `window.EchoNative`，
 * 目前有两个能力：按页面切换屏幕方向、进出全屏时隐藏系统栏。
 */

export type OrientationMode = "portrait" | "landscape" | "auto" | "locked";

interface EchoNativeBridge {
  setOrientation(mode: string): void;
  getOrientation(): string;
  setImmersive(on: boolean): void;
}

function bridge(): EchoNativeBridge | undefined {
  return (window as unknown as { EchoNative?: EchoNativeBridge }).EchoNative;
}

export function isAndroid(): boolean {
  return /Android/i.test(navigator.userAgent);
}

export function hasNativeBridge(): boolean {
  return Boolean(bridge());
}

/** 原生没注入（桌面 / 浏览器预览）时静默跳过，不影响其他逻辑。 */
export function setOrientation(mode: OrientationMode): void {
  try {
    bridge()?.setOrientation(mode);
  } catch (err) {
    console.warn("[platform] setOrientation failed", err);
  }
}

/**
 * 全屏时隐藏状态栏与导航条（M-08）：交给原生 WindowInsetsController 处理，
 * 从边缘上划可以临时唤出系统栏，退出全屏时恢复。
 */
export function setImmersive(on: boolean): void {
  try {
    bridge()?.setImmersive(on);
  } catch (err) {
    console.warn("[platform] setImmersive failed", err);
  }
}