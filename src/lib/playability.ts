import type { PlayStatus } from "../api/types";

/**
 * 格式兼容性探测：先用 `canPlayType` 按容器做一次预判，再由播放时的真实
 * `error` 事件做最终判定（见 PlayerPage）。
 *
 * 说明：`canPlayType` 只看容器与声明的编码，看不到文件内部真实的视频编码，
 * 所以 H.265 的 mp4 预判仍是「可播放」，要等实际解码失败才会落到 `no`；
 * MKV、MOV 这类 WebView2 原生不支持的容器会直接返回空串，标为「可能无法播放」。
 */
const MIME_BY_EXT: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  ts: "video/mp2t",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
};

let tester: HTMLVideoElement | null = null;

/** WebView2 明确不擅长直接播放的容器：即使 `canPlayType` 给了模糊答案也标为可疑。 */
const RISKY_EXTENSIONS = new Set(["mkv", "mov", "avi", "ts"]);

function mediaTester(): HTMLVideoElement | null {
  if (tester) {
    return tester;
  }
  if (typeof document === "undefined") {
    return null;
  }
  tester = document.createElement("video");
  return tester;
}

export function extensionOf(fileName: string): string {
  const index = fileName.lastIndexOf(".");
  return index >= 0 ? fileName.slice(index + 1).toLowerCase() : "";
}

/** 返回 `ok`（可播放）或 `maybe`（可能无法播放）；`no` 只由真实播放失败写入。 */
export function probePlayability(fileName: string): PlayStatus {
  const ext = extensionOf(fileName);
  if (RISKY_EXTENSIONS.has(ext)) {
    return "maybe";
  }
  const mime = MIME_BY_EXT[ext];
  if (!mime) {
    return "maybe";
  }
  const element = mediaTester();
  if (!element) {
    return "maybe";
  }
  // "" 表示当前内核不认识这个容器；maybe / probably 都先按可播放处理。
  return element.canPlayType(mime) === "" ? "maybe" : "ok";
}