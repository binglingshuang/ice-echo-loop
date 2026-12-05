import { convertFileSrc } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";

export interface MetaProbeResult {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  failed: boolean;
}

/** 把库内相对路径（media/xxx.mp4）转成播放器可用的 asset URL。 */
export async function resolveMediaSrc(relativePath: string): Promise<string> {
  const root = await appDataDir();
  return convertFileSrc(await join(root, relativePath));
}

/**
 * 用隐藏的 media 元素读取元信息。
 * 5 秒内没有 loadedmetadata 或触发 error，视为读取失败。
 */
export function probeMediaMeta(
  src: string,
  isVideo: boolean,
  timeoutMs = 5000,
): Promise<MetaProbeResult> {
  return new Promise((resolve) => {
    const element: HTMLVideoElement | HTMLAudioElement = document.createElement(
      isVideo ? "video" : "audio",
    );
    let settled = false;

    const finish = (result: MetaProbeResult) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timer);
      element.onloadedmetadata = null;
      element.onerror = null;
      element.removeAttribute("src");
      element.load();
      resolve(result);
    };

    const timer = window.setTimeout(() => {
      finish({ durationMs: null, width: null, height: null, failed: true });
    }, timeoutMs);

    element.preload = "metadata";
    element.onloadedmetadata = () => {
      const seconds = element.duration;
      const durationMs =
        Number.isFinite(seconds) && seconds > 0
          ? Math.round(seconds * 1000)
          : null;
      const video = element as HTMLVideoElement;
      const width = isVideo && video.videoWidth > 0 ? video.videoWidth : null;
      const height = isVideo && video.videoHeight > 0 ? video.videoHeight : null;
      finish({ durationMs, width, height, failed: durationMs == null });
    };
    element.onerror = () => {
      finish({ durationMs: null, width: null, height: null, failed: true });
    };

    element.src = src;
    element.load();
  });
}