/**
 * Android SAF（系统文件选择器）桥。
 * 原生侧 `EchoSaf` 把选中的 content:// 复制到应用缓存后回调路径，
 * 之后仍交给 Rust 的 import_start 做校验 / 去重 / 复制 / 空间预检。
 */

export interface SafStageProgress {
  fileName: string;
  index: number;
  total: number;
  copiedBytes: number;
  totalBytes: number;
}

export interface SafError {
  name: string;
  reason: string;
}

export interface SafPickResult {
  paths: string[];
  stagingDir: string | null;
  canceled: boolean;
  errors: SafError[];
}

type Emission =
  | ({ type: "progress" } & SafStageProgress)
  | {
      type: "done";
      paths: string[];
      stagingDir?: string | null;
      canceled: boolean;
      errors: SafError[];
    }
  | { type: "error"; message: string };

interface SafNative {
  pickFiles(): void;
  pickFolder(): void;
  pickSingleFile(): void;
  cancel(): void;
  cleanup(): void;
}

interface SafWindow extends Window {
  EchoSaf?: SafNative;
  __echoSafEmit?: (raw: string) => void;
}

const win = window as SafWindow;

function nativeBridge(): SafNative | undefined {
  return win.EchoSaf;
}

let pending:
  | {
      resolve: (result: SafPickResult) => void;
      onProgress?: (progress: SafStageProgress) => void;
    }
  | null = null;

function finish(result: SafPickResult) {
  const current = pending;
  pending = null;
  current?.resolve(result);
}

function handleEmission(raw: string) {
  let payload: Emission;
  try {
    payload = JSON.parse(raw) as Emission;
  } catch {
    return;
  }

  if (!pending) {
    return;
  }

  if (payload.type === "progress") {
    pending.onProgress?.(payload);
    return;
  }

  if (payload.type === "done") {
    finish({
      paths: payload.paths ?? [],
      stagingDir: payload.stagingDir ?? null,
      canceled: Boolean(payload.canceled),
      errors: payload.errors ?? [],
    });
    return;
  }

  finish({
    paths: [],
    stagingDir: null,
    canceled: false,
    errors: [{ name: "", reason: payload.message }],
  });
}

if (typeof window !== "undefined") {
  win.__echoSafEmit = handleEmission;
}

export function hasSafBridge(): boolean {
  return Boolean(nativeBridge());
}

/** 打开系统选择器；用户取消时返回 canceled=true、paths 为空。 */
export function pickWithSaf(
  kind: "files" | "folder" | "file",
  onProgress?: (progress: SafStageProgress) => void,
): Promise<SafPickResult> {
  const bridge = nativeBridge();
  if (!bridge) {
    return Promise.resolve({
      paths: [],
      stagingDir: null,
      canceled: true,
      errors: [],
    });
  }

  return new Promise<SafPickResult>((resolve) => {
    pending = { resolve, onProgress };
    try {
      if (kind === "folder") {
        bridge.pickFolder();
      } else if (kind === "file") {
        bridge.pickSingleFile();
      } else {
        bridge.pickFiles();
      }
    } catch (err) {
      finish({
        paths: [],
        stagingDir: null,
        canceled: false,
        errors: [{ name: "", reason: String(err) }],
      });
    }
  });
}

/** 单文件选择（配字幕 / 重新导入）：返回缓存里的副本路径，取消或失败返回 null。 */
export async function pickSinglePath(): Promise<string | null> {
  const result = await pickWithSaf("file");
  const path = result.paths[0] ?? null;
  if (!path) {
    cleanupSafStaging();
  }
  return path;
}

export function cancelSafPick(): void {
  try {
    nativeBridge()?.cancel();
  } catch {
    // 原生侧不可用时忽略
  }
}

/** 导入结束（完成或取消）后清掉缓存里的暂存副本。 */
export function cleanupSafStaging(): void {
  try {
    nativeBridge()?.cleanup();
  } catch {
    // 原生侧不可用时忽略
  }
}