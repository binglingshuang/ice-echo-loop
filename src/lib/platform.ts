/**
 * 平台判定 + Android 原生桥。
 * MainActivity 通过 addJavascriptInterface 注入 `window.EchoNative`，
 * 目前只有一个能力：按页面切换屏幕方向。
 */

export type OrientationMode = "portrait" | "auto" | "locked";

interface EchoNativeBridge {
  setOrientation(mode: string): void;
  getOrientation(): string;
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