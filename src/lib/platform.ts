/**
 * 平台判定 + Android 原生桥。
 * MainActivity 通过 addJavascriptInterface 注入 `window.EchoNative`，
 * 目前的能力：按页面切换屏幕方向、进出全屏时隐藏系统栏、退出应用。
 * 反向通知由原生调用 `window.EchoBack()` / `window.EchoPause()`（M-10）。
 */

export type OrientationMode = "portrait" | "landscape" | "auto" | "locked";

interface EchoNativeBridge {
  setOrientation(mode: string): void;
  getOrientation(): string;
  setImmersive(on: boolean): void;
  exitApp(): void;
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

/** 退出应用（M-10：素材库再按返回键、用户确认之后调用）。 */
export function exitApp(): void {
  try {
    bridge()?.exitApp();
  } catch (err) {
    console.warn("[platform] exitApp failed", err);
  }
}

// ---------- 返回键分发（M-10） ----------

/** 返回 true 表示这一层已经处理，不再往上退。 */
type BackHandler = () => boolean;

interface BackEntry {
  handler: BackHandler;
  priority: number;
  seq: number;
}

const backHandlers: BackEntry[] = [];
let backSeq = 0;

/**
 * 注册一层返回逻辑。优先级大的先响应（页面内「关弹层 / 收抽屉 / 退全屏」
 * 用 10，全局的「回素材库 / 退出确认」用默认 0），同优先级后注册的先响应。
 * 返回注销函数，组件卸载时调用。
 */
export function pushBackHandler(handler: BackHandler, priority = 0): () => void {
  backSeq += 1;
  const entry: BackEntry = { handler, priority, seq: backSeq };
  backHandlers.push(entry);
  return () => {
    const index = backHandlers.indexOf(entry);
    if (index >= 0) {
      backHandlers.splice(index, 1);
    }
  };
}

/** 从栈顶往下问一遍；返回 true 表示已处理（原生不算这次返回）。 */
export function handleNativeBack(): boolean {
  const ordered = [...backHandlers].sort(
    (a, b) => b.priority - a.priority || b.seq - a.seq,
  );
  for (const entry of ordered) {
    try {
      if (entry.handler()) {
        return true;
      }
    } catch (err) {
      console.warn("[platform] back handler failed", err);
    }
  }
  return false;
}

// ---------- 原生暂停通知（M-10） ----------

const pauseListeners = new Set<() => void>();

/**
 * 切后台、拔耳机、来电等系统事件触发的「先停下来」。
 * 返回注销函数。
 */
export function onNativePause(listener: () => void): () => void {
  pauseListeners.add(listener);
  return () => {
    pauseListeners.delete(listener);
  };
}

export function notifyPause(): void {
  for (const listener of pauseListeners) {
    try {
      listener();
    } catch (err) {
      console.warn("[platform] pause listener failed", err);
    }
  }
}

/**
 * 把回调挂到 window 上，供原生 `evaluateJavascript` 调用。
 * 必须在首帧之前装好，否则冷启动时按返回会被当成「没人处理」而直接退出。
 */
export function installNativeHooks(): void {
  const scope = window as unknown as {
    EchoBack?: () => boolean;
    EchoPause?: () => void;
  };
  scope.EchoBack = () => handleNativeBack();
  scope.EchoPause = () => notifyPause();
}