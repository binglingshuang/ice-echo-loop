import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Captions,
  ExternalLink,
  FileWarning,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  mediaApi,
  prefApi,
  subtitleApi,
  type CueRow,
  type MediaRow,
  type PlayStatus,
  type SubtitleRow,
} from "../api";
import { navigate } from "../app/router";
import {
  CAPTION_SIZE_LABEL,
  CAPTION_SIZES,
  StageCaption,
  parseCaptionSize,
  type CaptionSize,
} from "../components/StageCaption";
import { SubtitlePanel } from "../components/SubtitlePanel";
import { useImportStore } from "../ui/importStore";
import { resolveMediaSrc } from "../lib/mediaSrc";
import { findCueIndexAt } from "../lib/subtitle";
import { Button } from "../ui/Button";
import { toast } from "../ui/toast";

interface PlayerPageProps {
  id: string;
}

type CopyState = "checking" | "ready" | "missing";

const PANEL_MIN = 280;
const PANEL_MAX = 560;
const PANEL_DEFAULT = 360;

function clampPanel(width: number): number {
  if (!Number.isFinite(width)) {
    return PANEL_DEFAULT;
  }
  return Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(width)));
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatTime(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(rest)}`
    : `${pad(minutes)}:${pad(rest)}`;
}

/**
 * 按素材标题生成稳定的波形高度：同一素材每次进页面形状一致，
 * 纯前端绘制，不读取音频数据（D-21 只要求有视觉块，不做真实波形分析）。
 */
function buildWaveform(seed: string, count: number): number[] {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  const bars: number[] = [];
  for (let index = 0; index < count; index += 1) {
    hash = Math.imul(hash ^ (index + 1), 16777619);
    const noise = ((hash >>> 0) % 1000) / 1000;
    // 中间高、两端矮的包络，看起来更像一段完整音频。
    const envelope = Math.sin((Math.PI * (index + 0.5)) / count);
    bars.push(Math.round(6 + noise * 26 * (0.35 + 0.65 * envelope)));
  }
  return bars;
}

export function PlayerPage({ id }: PlayerPageProps) {
  const isDemo = id === "demo";
  const [copyState, setCopyState] = useState<CopyState>(
    isDemo ? "ready" : "checking",
  );
  const [row, setRow] = useState<MediaRow | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [failed, setFailed] = useState(false);
  // 格式兼容性：`maybe` 先给黄色提示，真实解码失败后落成 `no` 并暂停尝试。
  const [playStatus, setPlayStatus] = useState<PlayStatus | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [attemptAnyway, setAttemptAnyway] = useState(false);
  const [hintClosed, setHintClosed] = useState(false);
  // 播放中副本被外部删除 / 磁盘掉线：暂停并提示，可重试恢复。
  const [lost, setLost] = useState(false);
  const [lostNotice, setLostNotice] = useState<string | null>(null);
  // 字幕时间轴（D-22 ~ D-26）
  const [subtitle, setSubtitle] = useState<SubtitleRow | null>(null);
  const [cues, setCues] = useState<CueRow[]>([]);
  const [cuesLoading, setCuesLoading] = useState(false);
  const [subtitleBusy, setSubtitleBusy] = useState(false);
  const [activeCue, setActiveCue] = useState(-1);
  // 字幕整体偏移（D-29）：正数表示字幕延后出现，0.1s 步进，存偏好。
  const [offsetMs, setOffsetMs] = useState(0);
  // 画面下方字幕（D-27）：整体开关与字号三档，存偏好跨素材沿用。
  const [captionOn, setCaptionOn] = useState(true);
  const [captionSize, setCaptionSize] = useState<CaptionSize>("medium");
  // 重试时重建媒体元素，避开上一次的 error 状态。
  const [reloadKey, setReloadKey] = useState(0);
  const [panelWidth, setPanelWidth] = useState(PANEL_DEFAULT);
  const [resizing, setResizing] = useState(false);
  // 进度：拖动只更新预览，松手才 seek
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const [bufferedMs, setBufferedMs] = useState(0);
  const [buffering, setBuffering] = useState(false);
  // 音量：滑杆与图标共用一套状态，静音时记住上次音量
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [loopAll, setLoopAll] = useState(false);
  const lastVolumeRef = useRef(1);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const scrubbingRef = useRef(false);
  const scrubRef = useRef<number | null>(null);
  // 播放位置记忆：每 3s、暂停、退出各落库一次
  const rowRef = useRef<MediaRow | null>(null);
  const rememberRef = useRef(true);
  const lastWriteRef = useRef(0);
  const restoredRef = useRef(false);
  // 副本丢失时的位置与重试后的续播位置。
  const lostRef = useRef(false);
  const lostPositionRef = useRef(0);
  const resumeAtRef = useRef<number | null>(null);
  const cuesRef = useRef<CueRow[]>([]);
  const activeCueRef = useRef(-1);
  const offsetRef = useRef(0);
  offsetRef.current = offsetMs;
  const bumpImport = useImportStore((state) => state.bump);
  rowRef.current = row;

  const waveBars = useMemo(
    () => buildWaveform(row?.title ?? row?.fileName ?? "", 56),
    [row?.id, row?.title, row?.fileName],
  );

  // 音量与静音同步到媒体元素。
  useEffect(() => {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    element.volume = volume;
    element.muted = muted;
  }, [volume, muted, reloadKey]);

  // 变速保持音高（`preservesPitch`），语速按偏好跨素材沿用。
  useEffect(() => {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    element.playbackRate = speed;
    element.preservesPitch = true;
  }, [speed, reloadKey]);

  useEffect(() => {
    const element = videoRef.current;
    if (element) {
      element.loop = loopAll;
    }
  }, [loopAll, reloadKey]);

  useEffect(() => {
    let disposed = false;
    prefApi
      .all()
      .then((prefs) => {
        const saved = Number(prefs["playback.speed"]);
        if (!disposed && Number.isFinite(saved) && saved >= 0.5 && saved <= 2) {
          setSpeed(Math.round(saved * 100) / 100);
        }
      })
      .catch(() => {
        // 读取失败时按 1.0× 播放。
      });
    return () => {
      disposed = true;
    };
  }, []);

  // 字幕栏宽度按偏好恢复，默认 360px，拖动范围 280–560px。
  useEffect(() => {
    let disposed = false;
    prefApi
      .all()
      .then((prefs) => {
        if (disposed) {
          return;
        }
        const saved = Number(prefs["player.subtitle_width"]);
        if (Number.isFinite(saved) && saved > 0) {
          setPanelWidth(clampPanel(saved));
        }
        // 画面字幕：开关与字号都按偏好恢复（默认开、中号）。
        setCaptionOn(prefs["subtitle.show"] !== "false");
        setCaptionSize(parseCaptionSize(prefs["subtitle.font_size"]));
        const savedOffset = Number(prefs["subtitle.offset_ms"]);
        if (Number.isFinite(savedOffset)) {
          setOffsetMs(Math.round(savedOffset / 100) * 100);
        }
        // 关闭「记住播放位置」时既不恢复也不回写。
        rememberRef.current = prefs["playback.remember_position"] !== "false";
      })
      .catch(() => {
        // 读取失败时保持默认宽度。
      });
    return () => {
      disposed = true;
    };
  }, []);

  // 键盘快捷键：输入框聚焦、弹窗打开或焦点在按钮上时不拦截。
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;

      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (document.querySelector(".ui-dialog-overlay")) {
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      // 焦点在按钮上时交给浏览器默认行为，避免 Space 触发两次。
      if (tag === "BUTTON" && (event.key === " " || event.key === "Enter")) {
        return;
      }

      switch (event.key) {
        case " ":
          event.preventDefault();
          togglePlay();
          break;
        case "ArrowLeft":
          event.preventDefault();
          seekBy(-3000);
          break;
        case "ArrowRight":
          event.preventDefault();
          seekBy(3000);
          break;
        case "ArrowUp":
          event.preventDefault();
          jumpCue(-1);
          break;
        case "ArrowDown":
          event.preventDefault();
          jumpCue(1);
          break;
        case "[":
          event.preventDefault();
          changeSpeed(-0.05);
          break;
        case "]":
          event.preventDefault();
          changeSpeed(0.05);
          break;
        case "l":
        case "L":
          event.preventDefault();
          toggleLoop();
          break;
        default:
          break;
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [speed, loopAll]);

  // 直接粘贴地址或刷新进入播放页时，也要先确认副本还在。
  useEffect(() => {
    if (isDemo) {
      return;
    }
    let disposed = false;
    // 切换到另一个素材前，先把上一个的进度落库。
    const previous = rowRef.current;
    const element = videoRef.current;
    if (previous && previous.id !== id && element && element.currentTime > 0) {
      if (rememberRef.current) {
        const ms = Math.round(element.currentTime * 1000);
        const cueIndex =
          cuesRef.current.length > 0
            ? findCueIndexAt(cuesRef.current, ms, offsetRef.current)
            : -1;
        void mediaApi
          .setProgress(previous.id, ms, cueIndex >= 0 ? cueIndex : null)
          .catch(() => {});
      }
    }

    restoredRef.current = false;
    lastWriteRef.current = 0;
    setCopyState("checking");
    setFailed(false);
    setSrc(null);
    setRow(null);
    setPlayStatus(null);
    setUnsupported(false);
    setAttemptAnyway(false);
    setHintClosed(false);
    setLost(false);
    setLostNotice(null);
    setSubtitle(null);
    setCues([]);
    setCuesLoading(false);
    cuesRef.current = [];
    activeCueRef.current = -1;
    setActiveCue(-1);
    lostRef.current = false;
    lostPositionRef.current = 0;
    resumeAtRef.current = null;
    setPlaying(false);
    setCurrentMs(0);
    setScrubMs(null);
    setHoverMs(null);
    setBufferedMs(0);
    setBuffering(false);
    scrubbingRef.current = false;

    (async () => {
      const intact = await mediaApi.check(id).catch(() => false);
      if (disposed) {
        return;
      }
      if (!intact) {
        setCopyState("missing");
        return;
      }
      const media = await mediaApi.get(id).catch(() => null);
      if (disposed) {
        return;
      }
      if (!media) {
        setCopyState("missing");
        return;
      }
      setRow(media);
      setDurationMs(media.durationMs ?? 0);
      setPlayStatus(media.playStatus);
      // 已确认过「当前系统无法播放」的素材，先停在提示上，避免每次进页面白等失败。
      if (media.playStatus === "no") {
        setCopyState("ready");
        return;
      }
      // 播放地址只由 mediaSrc 一处解析，列表元信息探测用的是同一个函数。
      const resolved = await resolveMediaSrc(media.path).catch(() => null);
      if (disposed) {
        return;
      }
      if (!resolved) {
        setFailed(true);
        setCopyState("ready");
        return;
      }
      setSrc(resolved);
      setCopyState("ready");
    })();

    return () => {
      disposed = true;
    };
  }, [id, isDemo]);

  // 字幕：素材就绪后读取绑定与全部句子，供虚拟列表与当前句高亮使用。
  useEffect(() => {
    if (isDemo || !row) {
      return;
    }
    let disposed = false;
    void (async () => {
      setCuesLoading(true);
      const info = await subtitleApi.getByMedia(row.id).catch(() => null);
      if (disposed) {
        return;
      }
      setSubtitle(info);
      if (!info) {
        cuesRef.current = [];
        setCues([]);
        setCuesLoading(false);
        return;
      }
      const list = await subtitleApi.cues(row.id).catch(() => []);
      if (disposed) {
        return;
      }
      cuesRef.current = list;
      setCues(list);
      setCuesLoading(false);
      const element = videoRef.current;
      const index = element
        ? findCueIndexAt(list, Math.round(element.currentTime * 1000), offsetRef.current)
        : -1;
      activeCueRef.current = index;
      setActiveCue(index);
    })();
    return () => {
      disposed = true;
    };
  }, [row?.id, isDemo]);

  // 偏移改动后立即按新偏移重算当前句，右侧高亮与画面字幕同步换句。
  useEffect(() => {
    const element = videoRef.current;
    if (!element || cuesRef.current.length === 0) {
      return;
    }
    const index = findCueIndexAt(
      cuesRef.current,
      Math.round(element.currentTime * 1000),
      offsetMs,
    );
    if (index !== activeCueRef.current) {
      activeCueRef.current = index;
      setActiveCue(index);
    }
  }, [offsetMs]);

  /** 重新读取字幕（导入 / 切编码后都走这一条）。 */
  async function loadSubtitle(mediaId: string) {
    setCuesLoading(true);
    try {
      const info = await subtitleApi.getByMedia(mediaId).catch(() => null);
      setSubtitle(info);
      if (!info) {
        cuesRef.current = [];
        setCues([]);
        return;
      }
      const list = await subtitleApi.cues(mediaId).catch(() => []);
      cuesRef.current = list;
      setCues(list);
      const element = videoRef.current;
      const index = element
        ? findCueIndexAt(list, Math.round(element.currentTime * 1000), offsetRef.current)
        : -1;
      activeCueRef.current = index;
      setActiveCue(index);
    } finally {
      setCuesLoading(false);
    }
  }

  /** 选择一个本地字幕文件绑定到当前素材；已有字幕时等于替换。 */
  async function pickSubtitle() {
    const media = rowRef.current;
    if (!media || subtitleBusy) {
      return;
    }
    let picked: string | null = null;
    try {
      const chosen = await open({
        multiple: false,
        directory: false,
        title: "选择字幕文件",
        filters: [
          { name: "字幕文件", extensions: ["srt", "vtt", "txt"] },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      picked = typeof chosen === "string" ? chosen : null;
    } catch {
      return;
    }
    if (!picked) {
      return;
    }
    setSubtitleBusy(true);
    try {
      const result = await subtitleApi.importFile(media.id, picked);
      await loadSubtitle(media.id);
      bumpImport();
      toast.success(`已加载字幕，共 ${result.count} 句`);
      if (result.suspect) {
        toast.info("字幕里可能有异常字符，可在上方切换编码");
      }
    } catch {
      // 错误提示已由 api 层统一弹出。
    } finally {
      setSubtitleBusy(false);
    }
  }

  /** 切换编码后重新解析：`auto` 回到自动识别。 */
  async function changeEncoding(value: string) {
    const media = rowRef.current;
    if (!media || subtitleBusy) {
      return;
    }
    setSubtitleBusy(true);
    try {
      const result = await subtitleApi.setEncoding(
        media.id,
        value === "auto" ? null : value,
      );
      await loadSubtitle(media.id);
      const label = value === "auto" ? "自动识别" : value.toUpperCase();
      toast.success(`已按${label}重新解析，共 ${result.count} 句`);
      if (result.suspect) {
        toast.error("仍有异常字符，换一个编码试试");
      }
    } catch {
      // 错误提示已由 api 层统一弹出。
    } finally {
      setSubtitleBusy(false);
    }
  }

  /** 点击句子或上下句跳转：定位到该句（含整体偏移）的起点并继续播放。 */
  function seekToCue(cue: CueRow) {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    const target = Math.max(0, cue.startMs + offsetRef.current);
    element.currentTime = target / 1000;
    setCurrentMs(target);
    setScrubMs(null);
    lastWriteRef.current = target;
    activeCueRef.current = cue.index;
    setActiveCue(cue.index);
    if (element.paused) {
      void element.play().catch(() => setFailed(true));
    }
  }

  /** 字幕整体偏移：0.1s 步进、限制 ±10s，写入偏好；高亮、画面字幕与跳转都按它对齐。 */
  function changeOffset(deltaMs: number) {
    const next = Math.max(
      -10000,
      Math.min(10000, Math.round((offsetMs + deltaMs) / 100) * 100),
    );
    if (next === offsetMs) {
      return;
    }
    setOffsetMs(next);
    void prefApi.set("subtitle.offset_ms", String(next)).catch(() => {});
  }

  function resetOffset() {
    if (offsetMs === 0) {
      return;
    }
    setOffsetMs(0);
    void prefApi.set("subtitle.offset_ms", "0").catch(() => {});
  }

  function jumpCue(delta: number) {
    const list = cuesRef.current;
    if (list.length === 0) {
      toast.info("这个素材还没有字幕句");
      return;
    }
    const current = activeCueRef.current >= 0 ? activeCueRef.current : 0;
    const target = Math.min(list.length - 1, Math.max(0, current + delta));
    seekToCue(list[target]);
  }

  function togglePlay() {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    // 停在「无法播放」提示上时，控制条的播放键等同于「仍然尝试播放」。
    if (playStatus === "no" && !attemptAnyway) {
      void retryPlayback();
      return;
    }
    // 副本丢失时播放键等同于「重试」。
    if (lost) {
      void retryLost();
      return;
    }
    if (element.paused) {
      void element.play().catch(() => setFailed(true));
    } else {
      element.pause();
    }
  }

  /** 交给系统默认播放器打开副本，用于 WebView 解码不了的格式。 */
  async function openExternal() {
    const media = rowRef.current;
    videoRef.current?.pause();
    if (!media) {
      return;
    }
    try {
      await mediaApi.openExternal(media.id);
      toast.info("已交给系统播放器打开");
    } catch {
      // 错误提示已由 api 层统一弹出。
    }
  }

  /** 对标记为 `no` 的素材再试一次：清掉失败态并重新加载数据源。 */
  async function retryPlayback() {
    const media = rowRef.current;
    if (!media) {
      return;
    }
    setAttemptAnyway(true);
    setFailed(false);
    setUnsupported(false);
    if (src) {
      requestAnimationFrame(() => videoRef.current?.load());
      return;
    }
    const resolved = await resolveMediaSrc(media.path).catch(() => null);
    if (resolved) {
      setSrc(resolved);
    } else {
      setFailed(true);
    }
  }

  /** 播放失败时区分「格式不支持」与一般错误，前者落库避免重复尝试。 */
  function handleMediaError(element: HTMLVideoElement) {
    const code = element.error?.code ?? 0;
    // 3 = MEDIA_ERR_DECODE，4 = MEDIA_ERR_SRC_NOT_SUPPORTED
    if (code === 3 || code === 4) {
      setFailed(true);
      setUnsupported(true);
      const media = rowRef.current;
      if (media && playStatus !== "no") {
        setPlayStatus("no");
        void mediaApi.setPlayStatus(media.id, "no").catch(() => {});
      }
      return;
    }

    // 其余错误（网络中断、文件被删、磁盘掉线）先看副本是否还在。
    const media = rowRef.current;
    if (!media) {
      setFailed(true);
      return;
    }
    void mediaApi
      .check(media.id)
      .then((intact) => {
        if (intact) {
          setFailed(true);
        } else {
          markLost();
        }
      })
      .catch(() => setFailed(true));
  }

  /** 副本在播放中丢失：立刻暂停、记住位置并把当前素材转成缺失态。 */
  function markLost() {
    if (lostRef.current) {
      return;
    }
    lostRef.current = true;
    const element = videoRef.current;
    const media = rowRef.current;
    const position = element ? Math.round(element.currentTime * 1000) : 0;
    lostPositionRef.current = position > 0 ? position : 0;
    element?.pause();
    setPlaying(false);
    setBuffering(false);
    setFailed(false);
    setUnsupported(false);
    setLost(true);
    setLostNotice(null);
    // 顺手把进度写回，重试或回库后还能接着听。
    if (media && rememberRef.current && position > 0) {
      void mediaApi.setProgress(media.id, position, null).catch(() => {});
    }
    toast.error("文件已不可用，播放已暂停");
  }

  /** 重试：副本放回原位置后重建媒体元素，从丢失位置继续播放。 */
  async function retryLost() {
    const media = rowRef.current;
    if (!media) {
      return;
    }
    try {
      const intact = await mediaApi.check(media.id);
      if (!intact) {
        setLostNotice("副本仍不可用，请在素材库用「重新导入」恢复");
        toast.error("副本仍不可用，请在素材库用「重新导入」恢复");
        return;
      }
    } catch {
      return;
    }

    const resume = lostPositionRef.current;
    lostRef.current = false;
    lostPositionRef.current = 0;
    resumeAtRef.current = resume > 1000 ? resume : null;
    setLost(false);
    setLostNotice(null);
    setFailed(false);
    setUnsupported(false);
    setReloadKey((value) => value + 1);
  }

  // 播放页每 2 秒查一次副本：外部删除、清理工具回收、磁盘掉线都能在 3 秒内发现。
  useEffect(() => {
    if (isDemo || copyState !== "ready" || !row) {
      return;
    }
    let disposed = false;
    const timer = window.setInterval(() => {
      if (disposed || lostRef.current) {
        return;
      }
      void mediaApi
        .check(row.id)
        .then((intact) => {
          if (!disposed && !intact) {
            markLost();
          }
        })
        .catch(() => {
          // 单次校验失败不当作丢失，等下一轮。
        });
    }, 2000);

    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [id, isDemo, copyState, row?.id]);

  function ratioAt(event: ReactPointerEvent<HTMLDivElement>): number {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) {
      return 0;
    }
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  }

  function startScrub(event: ReactPointerEvent<HTMLDivElement>) {
    if (durationMs <= 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubbingRef.current = true;
    const start = ratioAt(event) * durationMs;
    scrubRef.current = start;
    setScrubMs(start);
  }

  function moveScrub(event: ReactPointerEvent<HTMLDivElement>) {
    if (durationMs <= 0) {
      return;
    }
    const ms = ratioAt(event) * durationMs;
    setHoverMs(ms);
    // 拖动期间只改预览时间，视频不跳转，避免来回拖动时反复 seek 卡顿。
    if (scrubbingRef.current) {
      scrubRef.current = ms;
      setScrubMs(ms);
    }
  }

  function endScrub(event: ReactPointerEvent<HTMLDivElement>) {
    if (!scrubbingRef.current) {
      return;
    }
    scrubbingRef.current = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 指针已释放时忽略。
    }

    const target = scrubRef.current;
    scrubRef.current = null;
    setScrubMs(null);
    if (target == null) {
      return;
    }

    const element = videoRef.current;
    if (element) {
      element.currentTime = target / 1000;
    }
    setCurrentMs(target);
  }

  function changeVolume(next: number) {
    const value = Math.min(1, Math.max(0, Number.isFinite(next) ? next : 0));
    setVolume(value);
    setMuted(value === 0);
    if (value > 0) {
      lastVolumeRef.current = value;
    }
  }

  function toggleMute() {
    if (muted || volume === 0) {
      const restore = lastVolumeRef.current > 0 ? lastVolumeRef.current : 1;
      setVolume(restore);
      setMuted(false);
      return;
    }
    lastVolumeRef.current = volume;
    setMuted(true);
  }

  function seekBy(deltaMs: number) {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    const total = Number.isFinite(element.duration) ? element.duration : 0;
    const next = Math.min(total, Math.max(0, element.currentTime + deltaMs / 1000));
    element.currentTime = next;
    setCurrentMs(next * 1000);
  }

  function changeSpeed(delta: number) {
    const next = Math.round(Math.min(2, Math.max(0.5, speed + delta)) * 100) / 100;
    if (next === speed) {
      return;
    }
    setSpeed(next);
    toast.info(`语速 ${next.toFixed(2)}×`);
    void prefApi
      .set("playback.speed", next.toFixed(2))
      .catch(() => {});
  }

  function toggleLoop() {
    const next = !loopAll;
    setLoopAll(next);
    toast.info(next ? "循环：整段循环" : "循环：不循环");
  }

  /** 画面字幕整体开关：只影响画面，右侧时间轴与高亮保持原样。 */
  function toggleCaption() {
    const next = !captionOn;
    setCaptionOn(next);
    void prefApi.set("subtitle.show", next ? "true" : "false").catch(() => {});
  }

  /** 字号按 小 → 中 → 大 循环，选择写入偏好，换素材与重启后沿用。 */
  function cycleCaptionSize() {
    const next =
      CAPTION_SIZES[(CAPTION_SIZES.indexOf(captionSize) + 1) % CAPTION_SIZES.length];
    setCaptionSize(next);
    void prefApi.set("subtitle.font_size", next).catch(() => {});
    toast.info(`画面字幕字号：${CAPTION_SIZE_LABEL[next]}`);
  }

  /** 把当前位置写回库内；`force` 为 false 时按 3s 节流后的调用方自行判断。 */
  function saveProgress(force = false) {
    const element = videoRef.current;
    const media = rowRef.current;
    if (!element || !media || !rememberRef.current) {
      return;
    }
    const ms = Math.round(element.currentTime * 1000);
    const cueIndex = activeCueRef.current >= 0 ? activeCueRef.current : null;
    if (!Number.isFinite(ms) || ms < 0) {
      return;
    }
    if (!force && Math.abs(ms - lastWriteRef.current) < 3000) {
      return;
    }
    lastWriteRef.current = ms;
    void mediaApi.setProgress(media.id, ms, cueIndex).catch(() => {});
  }

  // 离开播放页（返回列表、切素材、关闭页面）时补一次写入。
  useEffect(() => {
    return () => {
      const element = videoRef.current;
      const media = rowRef.current;
      if (!element || !media || !rememberRef.current) {
        return;
      }
      const ms = Math.round(element.currentTime * 1000);
      if (ms > 0) {
        const cueIndex = activeCueRef.current >= 0 ? activeCueRef.current : null;
        void mediaApi.setProgress(media.id, ms, cueIndex).catch(() => {});
      }
    };
  }, []);

  function commitPanelWidth(width: number) {
    const next = clampPanel(width);
    setPanelWidth(next);
    void prefApi
      .set("player.subtitle_width", String(next))
      .catch(() => {});
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { startX: event.clientX, startWidth: panelWidth };
    setResizing(true);
  }

  function onResizeMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    // 分隔条在右侧：向左拖动变宽。
    setPanelWidth(
      clampPanel(drag.startWidth + (drag.startX - event.clientX)),
    );
  }

  function endResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragRef.current) {
      return;
    }
    dragRef.current = null;
    setResizing(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 指针已释放时忽略。
    }
    commitPanelWidth(panelWidth);
  }

  if (isDemo) {
    return (
      <div className="player-page player-page--center">
        <div className="player-card">
          <div className="stage-placeholder">
            <span>播放页占位</span>
            <small>素材：{id}</small>
          </div>
          <p className="page-hint">
            D-15 起的真实播放需要库里已有素材，此占位仅用于开发环境路由自检。
          </p>
        </div>
      </div>
    );
  }

  if (copyState === "checking") {
    return (
      <div className="player-page player-page--center">
        <div className="empty">正在校验素材副本…</div>
      </div>
    );
  }

  if (copyState === "missing" || !row) {
    return (
      <div className="player-page player-page--center">
        <div className="player-card">
          <div className="stage-placeholder">
            <FileWarning size={26} />
            <span>素材副本缺失，暂时无法播放</span>
            <small>回到素材库后在对应行点「重新导入」即可恢复</small>
          </div>
          <Button
            variant="primary"
            onClick={() => navigate({ page: "library", view: "all" })}
          >
            返回素材库
          </Button>
        </div>
      </div>
    );
  }

  const media = row;

  // 上次已确认不支持时先停在提示上；用户仍可点「仍然尝试播放」。
  const probeBlocked = playStatus === "no" && !attemptAnyway;
  const showFormatHint =
    playStatus === "maybe" && !unsupported && !probeBlocked && !hintClosed;

  const totalMs = durationMs > 0 ? durationMs : 0;
  const captionAvailable = subtitle != null && cues.length > 0;
  const captionText =
    captionOn &&
    captionAvailable &&
    activeCue >= 0 &&
    activeCue < cues.length &&
    src != null &&
    !failed &&
    !lost &&
    !probeBlocked
      ? cues[activeCue].text
      : "";
  const shownMs = scrubMs ?? currentMs;
  const shownPct =
    totalMs > 0 ? Math.min(100, Math.max(0, (shownMs / totalMs) * 100)) : 0;
  const bufferedPct =
    totalMs > 0
      ? Math.min(100, Math.max(0, (bufferedMs / totalMs) * 100))
      : 0;

  return (
    <div
      className={`player-page${resizing ? " is-resizing" : ""}${
        scrubMs !== null ? " is-scrubbing" : ""
      }`}
      style={
        {
          "--panel-w": `${panelWidth}px`,
        } as CSSProperties
      }
    >
      <div className="player-main">
        <div className="player-left">
          <section className="stage-shell">
            <div
              className={`stage${media.type === "audio" ? " is-audio" : ""}`}
            >
              {media.type === "audio" && (
                <div
                  className={`audio-visual${playing ? " is-playing" : ""}`}
                >
                  <div className="audio-wave" aria-hidden="true">
                    {waveBars.map((height, index) => (
                      <span
                        key={index}
                        style={{
                          height: `${height}px`,
                          animationDelay: `${(index % 9) * 80}ms`,
                        }}
                      />
                    ))}
                  </div>
                  <strong>{media.title}</strong>
                  <span className="audio-meta">{media.fileName}</span>
                </div>
              )}

              <video
                key={reloadKey}
                ref={videoRef}
                className={`media-el${
                  media.type === "audio" ? " media-el--audio" : ""
                }`}
                src={src ?? undefined}
                preload="metadata"
                onClick={togglePlay}
                onPlay={() => setPlaying(true)}
                onPause={() => {
                  setPlaying(false);
                  saveProgress(true);
                }}
                onTimeUpdate={(event) => {
                  const element = event.currentTarget;
                  const nowMs = element.currentTime * 1000;
                  setCurrentMs(nowMs);
                  // 高亮只在句子真正切换时改状态，避免每帧重渲染字幕列表。
                  if (cuesRef.current.length > 0) {
                    const next = findCueIndexAt(cuesRef.current, Math.round(nowMs), offsetRef.current);
                    if (next !== activeCueRef.current) {
                      activeCueRef.current = next;
                      setActiveCue(next);
                    }
                  }
                  if (element.paused) {
                    return;
                  }
                  const ms = Math.round(element.currentTime * 1000);
                  if (Math.abs(ms - lastWriteRef.current) >= 3000) {
                    lastWriteRef.current = ms;
                    const media = rowRef.current;
                    if (media && rememberRef.current) {
                      const cueIndex =
                        activeCueRef.current >= 0 ? activeCueRef.current : null;
                      void mediaApi
                        .setProgress(media.id, ms, cueIndex)
                        .catch(() => {});
                    }
                  }
                }}
                onLoadedMetadata={(event) => {
                  const element = event.currentTarget;
                  const seconds = element.duration;
                  if (Number.isFinite(seconds) && seconds > 0) {
                    setDurationMs(Math.round(seconds * 1000));
                  }
                  // 副本恢复后从丢失位置续播，不再走「按上次进度恢复」。
                  const resumeAt = resumeAtRef.current;
                  if (resumeAt != null) {
                    resumeAtRef.current = null;
                    restoredRef.current = true;
                    element.currentTime = resumeAt / 1000;
                    setCurrentMs(resumeAt);
                    lastWriteRef.current = resumeAt;
                    void element.play().catch(() => {});
                    return;
                  }
                  // 恢复上次位置：有句序号时从该句开头起（字幕接入后），否则按毫秒。
                  const media = rowRef.current;
                  if (
                    restoredRef.current ||
                    !media ||
                    !rememberRef.current ||
                    !Number.isFinite(seconds)
                  ) {
                    return;
                  }
                  restoredRef.current = true;
                  const target = media.lastPositionMs ?? 0;
                  if (target > 1000 && target < seconds * 1000 - 1000) {
                    element.currentTime = target / 1000;
                    setCurrentMs(target);
                    lastWriteRef.current = target;
                  }
                }}
                onError={(event) => handleMediaError(event.currentTarget)}
                onEnded={() => setPlaying(false)}
                onWaiting={() => setBuffering(true)}
                onPlaying={() => {
                  setBuffering(false);
                  // 预判可疑但实际能解码出声画，就把状态提升为可播放。
                  const media = rowRef.current;
                  if (media && playStatus !== "ok") {
                    setPlayStatus("ok");
                    void mediaApi.setPlayStatus(media.id, "ok").catch(() => {});
                  }
                }}
                onCanPlay={() => setBuffering(false)}
                onProgress={(event) => {
                  const ranges = event.currentTarget.buffered;
                  if (ranges.length > 0) {
                    setBufferedMs(ranges.end(ranges.length - 1) * 1000);
                  }
                }}
              />

              {!src && !failed && !probeBlocked && !lost && (
                <div className="stage-hint">正在打开副本…</div>
              )}

              {/* 画面下方当前句：与右侧高亮共用同一个当前句序号，偏移接入后自动同步 */}
              <StageCaption text={captionText} size={captionSize} />

              {showFormatHint && !lost && (
                <div className="stage-banner" role="status">
                  <span>这个格式可能无法播放（MKV 等容器依赖系统解码器）</span>
                  <button
                    type="button"
                    onClick={() => void openExternal()}
                  >
                    用系统播放器打开
                  </button>
                  <button
                    type="button"
                    className="stage-banner-close"
                    title="关闭提示"
                    aria-label="关闭提示"
                    onClick={() => setHintClosed(true)}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}

              {probeBlocked && !lost && (
                <div className="stage-error">
                  <FileWarning size={22} />
                  <span>当前系统无法播放此格式</span>
                  <small>
                    上次播放时解码失败，已记录该素材在当前系统不可播放。
                    可以用系统播放器打开，或仍尝试一次。
                  </small>
                  <div className="stage-actions">
                    <Button
                      variant="primary"
                      icon={<ExternalLink size={13} />}
                      onClick={() => void openExternal()}
                    >
                      用系统播放器打开
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => void retryPlayback()}
                    >
                      仍然尝试播放
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => navigate({ page: "library", view: "all" })}
                    >
                      返回素材库
                    </Button>
                  </div>
                </div>
              )}

              {failed && !probeBlocked && !lost && (
                <div className="stage-error">
                  <FileWarning size={22} />
                  <span>
                    {unsupported ? "当前系统无法播放此格式" : "无法播放这个文件"}
                  </span>
                  <small>
                    {unsupported
                      ? "副本使用了当前内核不支持的容器或编码（如 MKV / H.265），可以交给系统播放器，或回到素材库换成其他格式。"
                      : "副本可能已损坏或读取失败；可回到素材库重新导入，或换系统播放器试试。"}
                  </small>
                  <div className="stage-actions">
                    <Button
                      variant="primary"
                      icon={<ExternalLink size={13} />}
                      onClick={() => void openExternal()}
                    >
                      用系统播放器打开
                    </Button>
                    {!unsupported && src && (
                      <Button
                        variant="secondary"
                        onClick={() => void retryPlayback()}
                      >
                        重试
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      onClick={() => navigate({ page: "library", view: "all" })}
                    >
                      返回素材库
                    </Button>
                  </div>
                </div>
              )}

              {lost && (
                <div className="stage-error">
                  <FileWarning size={22} />
                  <span>文件已不可用</span>
                  <small>
                    副本可能被移动、删除，或所在磁盘已断开。把文件放回原位置后点「重试」继续播放；
                    无法恢复时回素材库点「重新导入」。
                  </small>
                  {lostNotice && (
                    <span className="stage-notice">{lostNotice}</span>
                  )}
                  <div className="stage-actions">
                    <Button
                      variant="primary"
                      icon={<RotateCcw size={13} />}
                      onClick={() => void retryLost()}
                    >
                      重试
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => navigate({ page: "library", view: "all" })}
                    >
                      返回素材库
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </section>

          <section className="console">
            <div
              className="console-track"
              role="slider"
              aria-label="播放进度"
              aria-valuemin={0}
              aria-valuemax={Math.round(durationMs)}
              aria-valuenow={Math.round(shownMs)}
              tabIndex={0}
              onPointerDown={startScrub}
              onPointerMove={moveScrub}
              onPointerUp={endScrub}
              onPointerCancel={endScrub}
              onPointerLeave={() => setHoverMs(null)}
            >
              <div className="rail">
                <span
                  className="buffered"
                  style={{ width: `${bufferedPct}%` }}
                />
                <span className="fill" style={{ width: `${shownPct}%` }} />
                <span className="knob" style={{ left: `${shownPct}%` }} />
              </div>

              {hoverMs != null && totalMs > 0 && (
                <span
                  className="rail-tip"
                  style={{ left: `${Math.min(100, (hoverMs / totalMs) * 100)}%` }}
                >
                  {formatTime(hoverMs)}
                </span>
              )}
            </div>

            <div className="console-row">
              <button
                type="button"
                className="console-play"
                title={playing ? "暂停" : "播放"}
                onClick={togglePlay}
              >
                {playing ? <Pause size={16} /> : <Play size={16} />}
              </button>

              <span className="console-time">
                {formatTime(shownMs)} / {formatTime(durationMs)}
              </span>

              {buffering && <span className="console-note">缓冲中…</span>}
              {speed !== 1 && (
                <span className="console-note">{speed.toFixed(2)}×</span>
              )}
              {loopAll && <span className="console-note">整段循环</span>}

              <span className="console-spacer" />

              <div className="volume">
                <button
                  type="button"
                  className="console-icon"
                  title={muted || volume === 0 ? "取消静音" : "静音"}
                  onClick={toggleMute}
                >
                  {muted || volume === 0 ? (
                    <VolumeX size={15} />
                  ) : volume < 0.5 ? (
                    <Volume1 size={15} />
                  ) : (
                    <Volume2 size={15} />
                  )}
                </button>
                <input
                  className="volume-range"
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={muted ? 0 : volume}
                  aria-label="音量"
                  onChange={(event) => changeVolume(Number(event.target.value))}
                />
              </div>

              <div className="caption-ctl">
                <button
                  type="button"
                  className={`console-icon${captionOn ? " is-on" : ""}`}
                  title={
                    captionOn
                      ? "画面字幕：开（点击关闭，右侧时间轴不受影响）"
                      : "画面字幕：关（点击在画面上显示）"
                  }
                  aria-pressed={captionOn}
                  disabled={!captionAvailable}
                  onClick={toggleCaption}
                >
                  <Captions size={15} />
                </button>
                <button
                  type="button"
                  className="caption-size"
                  title="画面字幕字号：小 / 中 / 大（点击切换）"
                  disabled={!captionAvailable || !captionOn}
                  onClick={cycleCaptionSize}
                >
                  {CAPTION_SIZE_LABEL[captionSize]}
                </button>
              </div>

              <button
                type="button"
                className="console-icon"
                title={subtitle ? "替换字幕文件" : "加载字幕文件"}
                disabled={subtitleBusy || !row}
                onClick={() => void pickSubtitle()}
              >
                <Captions size={15} />
              </button>

              <button
                type="button"
                className="console-icon"
                title="全屏（后续任务接入）"
                disabled
              >
                <Maximize2 size={14} />
              </button>
            </div>
          </section>
        </div>

        <div
          className="splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整字幕栏宽度"
          title="拖动调整字幕栏宽度（双击恢复 360）"
          onPointerDown={startResize}
          onPointerMove={onResizeMove}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onDoubleClick={() => commitPanelWidth(PANEL_DEFAULT)}
        />

        <SubtitlePanel
          subtitle={subtitle}
          cues={cues}
          activeIndex={activeCue}
          loading={cuesLoading}
          busy={subtitleBusy}
          offsetMs={offsetMs}
          onOffsetChange={changeOffset}
          onOffsetReset={resetOffset}
          onLoadSubtitle={() => void pickSubtitle()}
          onEncodingChange={(value) => void changeEncoding(value)}
          onSeekCue={seekToCue}
        />
      </div>
    </div>
  );
}