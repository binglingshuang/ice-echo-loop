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
  Languages,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  collectionApi,
  mediaApi,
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
import { CollectBubble } from "../components/CollectBubble";
import { SpeedControl } from "../components/SpeedControl";
import { LoopControl } from "../components/LoopControl";
import { useImportStore } from "../ui/importStore";
import { isAndroid, onNativePause, pushBackHandler, setImmersive, setOrientation } from "../lib/platform";
import { cleanupSafStaging, pickSinglePath } from "../api/saf";
import { resolveMediaSrc } from "../lib/mediaSrc";
import { COMPACT_QUERY, LANDSCAPE_QUERY, useMediaQuery } from "../lib/useMediaQuery";
import { findCueIndexAt } from "../lib/subtitle";
import {
  buildTranslateUrl,
  cleanCueText,
  copyText,
  openInBrowser,
} from "../lib/translate";
import {
  LOOP_HINT,
  LOOP_LABEL,
  clampSpeed,
  formatSpeed,
  parseLoopMode,
  snapToCueBoundary,
  type LoopMode,
} from "../lib/loop";
import { Tooltip } from "../ui/Tooltip";
import { Button } from "../ui/Button";
import { toast } from "../ui/toast";
import { useTitleStore } from "../ui/titleStore";
import { getPref, setPref, usePref } from "../ui/prefsStore";

interface PlayerPageProps {
  id: string;
  /** 从收藏夹跳过来时的目标句序号。 */
  cue?: number;
}

type CopyState = "checking" | "ready" | "missing";

const PANEL_MIN = 280;
const PANEL_MAX = 560;
const PANEL_DEFAULT = 360;

/** 需要独占空格的输入类型；其余 input（range / checkbox / button…）不拦空格。 */
const TEXT_INPUT_TYPES = [
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
];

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

export function PlayerPage({ id, cue }: PlayerPageProps) {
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
  // 失败原因（MediaError 码 / play() 拒绝原因），失败占位里显示，便于定位。
  const [failReason, setFailReason] = useState<string | null>(null);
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
  /** 上一次「复制并翻译」的时间戳：1.5s 内连按不再开新标签页。 */
  const lastTranslateRef = useRef(0);
  // 字幕整体偏移（D-29）：正数表示字幕延后出现，0.1s 步进，存偏好。
  const [offsetMs, setOffsetMs] = useState(
    () => Number(getPref("subtitle.offset_ms")) || 0,
  );
  // 画面下方字幕（D-27）：整体开关与字号三档，存偏好跨素材沿用。
  const [captionOn, setCaptionOn] = useState(
    () => getPref("subtitle.show") !== "false",
  );
  const [captionSize, setCaptionSize] = useState<CaptionSize>(() =>
    parseCaptionSize(getPref("subtitle.font_size")),
  );
  // 重试时重建媒体元素，避开上一次的 error 状态。
  const [reloadKey, setReloadKey] = useState(0);
  // 收藏（L · C-06/C-07）：该字幕下已收藏的句序号，以及当前打开的气泡。
  const [collectedCues, setCollectedCues] = useState<Set<number>>(
    () => new Set(),
  );
  const [collectBubble, setCollectBubble] = useState<{
    cue: CueRow;
    anchor: HTMLElement;
    mode: "create" | "edit";
    tags: string[];
    collectionId: number | null;
  } | null>(null);
  const [collectBusy, setCollectBusy] = useState(false);
  /** 待跳转的句序号：字幕后与 metadata 后各试一次，谁先就绪谁执行。 */
  const pendingCueRef = useRef<number | null>(cue ?? null);
  const [panelWidth, setPanelWidth] = useState(() =>
    clampPanel(Number(getPref("player.subtitle_width"))),
  );
  const [resizing, setResizing] = useState(false);
  // 进度：拖动只更新预览，松手才 seek
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const [bufferedMs, setBufferedMs] = useState(0);
  const [buffering, setBuffering] = useState(false);
  // 音量：滑杆与图标共用一套状态，静音时记住上次音量
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(() =>
    clampSpeed(Number(getPref("playback.speed"))),
  );
  // 循环（D-31 ~ D-33）：四态模式、A/B 两点与切换浮层
  const [loopMode, setLoopMode] = useState<LoopMode>(() =>
    parseLoopMode(getPref("playback.loop_mode")),
  );
  const [loopMenuOpen, setLoopMenuOpen] = useState(false);
  // 窄屏（<960）：控制条只留主控，次要项收进「更多」弹层（M-05）
  const compact = useMediaQuery(COMPACT_QUERY);
  /** 逐句翻译只在桌面端提供（Android 走系统分享更自然，本期不做）。 */
  const android = isAndroid();
  // 手机横屏（M-06）：同一套 DOM 换成「左画面、右字幕」双栏，控制条仍走紧凑版
  const landscape = useMediaQuery(LANDSCAPE_QUERY);
  const [moreOpen, setMoreOpen] = useState(false);
  // 手机竖屏的字幕抽屉（M-07）：画面贴在顶部、列表接在画面下沿，把手只切换设置区
  const drawerMode = compact && !landscape;
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** 视频真实画幅（宽 / 高）：让舞台按它算高度，不再靠黑边凑数。 */
  const [videoRatio, setVideoRatio] = useState<number | null>(null);
  /** 底部控制条高度：抽屉要从它上沿开始让位，列表也要留出这段内边距。 */
  const [consoleH, setConsoleH] = useState(0);
  const sheetRef = useRef<HTMLElement | null>(null);
  const consoleRef = useRef<HTMLElement | null>(null);
  const collapseDrawerOnTap =
    usePref("subtitle.drawer_collapse_on_tap") !== "false";
  // 全屏（M-08）：手机上走沉浸层，桌面交给浏览器全屏 API
  const [fullscreen, setFullscreen] = useState(false);
  const [abA, setAbA] = useState<number | null>(null);
  const [abB, setAbB] = useState<number | null>(null);
  const [sentenceGapMs] = useState(() =>
    Math.min(500, Math.max(0, Number(getPref("playback.sentence_gap_ms")))),
  );
  const [flash, setFlash] = useState<{
    id: number;
    tone: "info" | "warn";
    text: string;
    sub?: string;
  } | null>(null);
  const lastVolumeRef = useRef(1);
  const loopModeRef = useRef<LoopMode>("none");
  const abARef = useRef<number | null>(null);
  const abBRef = useRef<number | null>(null);
  const gapRef = useRef(200);
  const lastLoopJumpRef = useRef(0);
  const holdTimerRef = useRef<number | null>(null);
  const holdActiveRef = useRef(false);
  const holdStartRef = useRef(0);
  // 单句循环的目标句：只在进入模式或用户主动跳转时更新，避免播到句末时被「下一句」顶掉
  const sentenceIndexRef = useRef(-1);
  const flashTimerRef = useRef<number | null>(null);
  loopModeRef.current = loopMode;
  abARef.current = abA;
  abBRef.current = abB;
  gapRef.current = sentenceGapMs;
  const videoRef = useRef<HTMLVideoElement>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const scrubbingRef = useRef(false);
  const scrubRef = useRef<number | null>(null);
  // 播放位置记忆：每 3s、暂停、退出各落库一次
  const rowRef = useRef<MediaRow | null>(null);
  const rememberRef = useRef(getPref("playback.remember_position") !== "false");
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
  const setTitleMedia = useTitleStore((state) => state.setMedia);
  // 字幕自动滚动跟随：设置页关闭后，播放中不再滚动列表，也不出现「暂停跟随」浮标。
  const autoFollow = usePref("subtitle.auto_follow") !== "false";
  rowRef.current = row;

  // 标题栏显示当前素材名（超长标题在芯片里省略，悬停看全文）。
  useEffect(() => {
    setTitleMedia(
      row ? row.title : null,
      row?.type === "audio" ? "audio" : "video",
    );
  }, [row?.id, row?.title, row?.type, setTitleMedia]);

  useEffect(() => () => setTitleMedia(null), [setTitleMedia]);

  // 回到宽屏 / 换素材时收起「更多」弹层，避免它挂在已失效的锚点上。
  useEffect(() => {
    if (!compact) {
      setMoreOpen(false);
    }
  }, [compact]);

  useEffect(() => {
    setMoreOpen(false);
    // 换素材时先回到默认画幅，等新素材的元数据到了再按真实比例调整。
    setVideoRatio(null);
  }, [id]);

  // 旋屏会把布局从上下结构翻成双栏（或翻回去），弹层收掉再重新打开，避免挂在旧位置。
  useEffect(() => {
    setMoreOpen(false);
  }, [landscape]);

  // 退出抽屉模式（旋屏成横屏双栏 / 窗口变宽）时收回设置区，免得回到桌面布局还带着展开态。
  useEffect(() => {
    if (!drawerMode) {
      setDrawerOpen(false);
    }
  }, [drawerMode]);

  // 全屏（M-08）：隐藏标题栏与系统栏、锁横屏；退出时恢复自动旋转。
  useEffect(() => {
    if (!fullscreen) {
      return;
    }
    const root = document.documentElement;
    root.classList.add("is-immersive");
    setImmersive(true);
    setOrientation("landscape");
    return () => {
      root.classList.remove("is-immersive");
      setImmersive(false);
      setOrientation("auto");
    };
  }, [fullscreen]);

  // 系统返回键（M-10）：先关弹层 / 收抽屉 / 退全屏，都不适用时交回全局（回素材库）。
  useEffect(
    () =>
      pushBackHandler(() => {
        if (moreOpen) {
          setMoreOpen(false);
          return true;
        }
        if (loopMenuOpen) {
          setLoopMenuOpen(false);
          return true;
        }
        if (drawerMode && drawerOpen) {
          setDrawerOpen(false);
          return true;
        }
        if (fullscreen) {
          void toggleFullscreen();
          return true;
        }
        return false;
      }, 10),
    [moreOpen, loopMenuOpen, drawerMode, drawerOpen, fullscreen],
  );

  // 切后台 / 拔耳机 / 来电（M-10）：一律先暂停，不做后台音频播放；
  // 回到前台只把控制条亮出来，由用户自己继续，不自动续播。
  useEffect(() => {
    const pauseNow = () => {
      const element = videoRef.current;
      if (element && !element.paused) {
        element.pause();
      }
    };
    const offNative = onNativePause(pauseNow);
    const onVisibility = () => {
      if (document.hidden) {
        pauseNow();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      offNative();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // 底部控制条的实际高度：抽屉 bottom 与列表底部留白都按它算（字号 / 旋屏都会变）。
  useEffect(() => {
    const element = consoleRef.current;
    if (!element) {
      return;
    }
    const apply = () => setConsoleH(element.offsetHeight);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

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

  // 整段循环交给媒体元素自身的 loop，单句与 A-B 由 rAF 判定边界。
  useEffect(() => {
    const element = videoRef.current;
    if (element) {
      element.loop = loopMode === "all";
    }
  }, [loopMode, reloadKey]);

  // 偏好统一在启动时读入 store（D-40），播放页直接用同步值初始化：
  // - 语速 / 循环模式 / 单句间隔跨素材与重启沿用；
  // - 字幕栏宽度、画面字幕开关与字号、整体偏移同样来自 store；
  // - 关闭「记住播放位置」时既不恢复也不回写（见 rememberRef 初始化）。

  // 键盘快捷键：只要播放页在前台，空格统一控制播放/暂停，与焦点在哪无关。
  // 监听放在捕获阶段：先于页面内任何元素（播放键、字幕行、画面字幕开关……）
  // 拿到事件，preventDefault 挡掉「空格=点击当前焦点按钮」，stopPropagation
  // 挡掉元素自身的空格处理，避免一次按键既触发按钮又触发播放切换。
  useEffect(() => {
    /**
     * 决定这次按键是否让位给原生控件。
     * `spaceTarget` 为 true 时只挡住「空格」：只有文字输入类独占空格，
     * 滑块这类控件空格本来就没用，其它方向键仍然留给控件自己。
     */
    function shouldIgnore(event: KeyboardEvent, spaceTarget: boolean): boolean {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const inputType = (target as HTMLInputElement | null)?.type ?? "";

      const isField =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable);

      const isTextEntry =
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable) ||
        (tag === "INPUT" && TEXT_INPUT_TYPES.includes(inputType));

      return (
        (spaceTarget ? isTextEntry : isField) ||
        Boolean(document.querySelector(".ui-dialog-overlay")) ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing
      );
    }

    /** 空格在部分引擎里于 keyup 才触发按钮点击，一并吃掉。 */
    function onKeyUp(event: KeyboardEvent) {
      if (event.key !== " " && event.key !== "Spacebar") {
        return;
      }
      if (shouldIgnore(event, true)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    }

    function onKeyDown(event: KeyboardEvent) {
      const isSpace = event.key === " " || event.key === "Spacebar";
      if (shouldIgnore(event, isSpace)) {
        return;
      }

      switch (event.key) {
        case " ":
        case "Spacebar":
          event.preventDefault();
          event.stopPropagation();
          // 长按空格只算一次，避免连续切换。
          if (!event.repeat) {
            togglePlay();
          }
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
          setPlaybackSpeed(speed - 0.05);
          break;
        case "]":
          event.preventDefault();
          setPlaybackSpeed(speed + 0.05);
          break;
        case "l":
        case "L":
          // 只打开选择弹层，不再轮流切换模式。
          event.preventDefault();
          setLoopMenuOpen((value) => !value);
          break;
        case "f":
        case "F":
          event.preventDefault();
          void toggleFullscreen();
          break;
        case "a":
        case "A":
          event.preventDefault();
          setPointA();
          break;
        case "b":
        case "B":
          event.preventDefault();
          setPointB();
          break;
        case "x":
        case "X":
          if (abARef.current != null || abBRef.current != null) {
            event.preventDefault();
            clearAB();
          }
          break;
        default:
          break;
      }
    }

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  });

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
    setFailReason(null);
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
    sentenceIndexRef.current = -1;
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
    // A/B 两点属于单个素材，换素材后清空，避免沿用上一段的时间戳。
    setAbA(null);
    setAbB(null);
    cancelHold();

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
        failWith("无法解析播放地址（数据目录可能已变更）");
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
      sentenceIndexRef.current = index;
      setActiveCue(index);
      // 从收藏夹进来时，字幕后立刻尝试定位（媒体没就绪则等 metadata）。
      maybeJumpToCue();
    })();
    return () => {
      disposed = true;
    };
  }, [row?.id, isDemo]);

  // 已收藏句序号：进页面拉一次，切换素材 / 换字幕时重新拉。
  useEffect(() => {
    const subtitleId = subtitle?.id;
    if (!subtitleId) {
      setCollectedCues(new Set());
      return;
    }
    let disposed = false;
    collectionApi
      .collectedCues(subtitleId)
      .then((indices) => {
        if (!disposed) {
          setCollectedCues(new Set(indices));
        }
      })
      .catch(() => {
        // 错误提示已由 api 层统一处理。
      });
    return () => {
      disposed = true;
    };
  }, [subtitle?.id]);

  // 句序号变化（同一素材内跳到另一句）时重新排队；换成别的素材但没有
  // 句序号时要把排队清掉，免得沿用到新素材上。
  useEffect(() => {
    pendingCueRef.current = cue ?? null;
    if (cue != null) {
      maybeJumpToCue();
    }
    // maybeJumpToCue 读取的都是 ref，不需要列入依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cue, id]);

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
    if (loopModeRef.current === "sentence") {
      sentenceIndexRef.current = index;
    }
  }, [offsetMs]);

  /**
   * 单句 / A-B 的边界判定：只在播放中用 rAF 检查，
   * 暂停时完全不跑，避免空转。
   */
  useEffect(() => {
    if (!playing) {
      return;
    }
    let raf = 0;
    const tick = () => {
      const element = videoRef.current;
      if (element && !element.paused && !element.seeking) {
        checkLoopBoundary(element);
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [playing, loopMode, abA, abB, sentenceGapMs, offsetMs, reloadKey]);

  // 离开播放页时清掉三个定时器，避免卸载后还有回调改状态。
  useEffect(() => {
    return () => {
      if (holdTimerRef.current != null) {
        window.clearTimeout(holdTimerRef.current);
      }
      if (flashTimerRef.current != null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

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
      sentenceIndexRef.current = index;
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
      const chosen = isAndroid()
        ? await pickSinglePath()
        : await open({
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
      // 默认编码来自偏好（D-37）：auto 交给自动识别，UTF-8 / GBK 按该编码强制解码。
      const encodingPref = getPref("subtitle.encoding");
      const result = await subtitleApi.importFile(
        media.id,
        picked,
        encodingPref === "auto" ? null : encodingPref,
      );
      await loadSubtitle(media.id);
      bumpImport();
      toast.success(`已加载字幕，共 ${result.count} 句`);
      if (result.suspect) {
        toast.info("字幕里可能有异常字符，可在上方切换编码");
      }
    } catch {
      // 错误提示已由 api 层统一弹出。
    } finally {
      if (isAndroid()) {
        cleanupSafStaging();
      }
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

  /**
   * 跳到某句开头：含整体偏移。
   * `keepPlayState` 为 true 时保持当前播放状态（上下句跳转），否则句一点即播。
   */
  function seekToCue(cue: CueRow, options?: { keepPlayState?: boolean }) {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    const shouldPlay = options?.keepPlayState
      ? !element.paused || holdActiveRef.current
      : true;
    cancelHold();
    const target = Math.max(0, cue.startMs + offsetRef.current);
    element.currentTime = target / 1000;
    setCurrentMs(target);
    setScrubMs(null);
    lastWriteRef.current = target;
    activeCueRef.current = cue.index;
    sentenceIndexRef.current = cue.index;
    setActiveCue(cue.index);
    if (shouldPlay) {
      void element.play().catch(handlePlayRejection);
    }
  }

  /**
   * 从收藏夹跳过来时定位到指定句：字幕就绪、媒体元数据就绪各试一次，
   * 哪边后到哪边执行；都满足时清空排队，不会重复跳。
   */
  function maybeJumpToCue() {
    const index = pendingCueRef.current;
    const element = videoRef.current;
    if (index == null || !element || element.readyState < 1) {
      return;
    }
    const list = cuesRef.current;
    if (list.length === 0) {
      return;
    }
    const target = list.find((item) => item.index === index);
    pendingCueRef.current = null;
    // 带句序号进入时不再按「上次进度」恢复。
    restoredRef.current = true;
    if (!target) {
      toast.info("该句子已不存在");
      return;
    }
    seekToCue(target);
  }

  function markCollected(index: number, on: boolean) {
    setCollectedCues((prev) => {
      const next = new Set(prev);
      if (on) {
        next.add(index);
      } else {
        next.delete(index);
      }
      return next;
    });
  }

  /** 点星：未收藏开收藏气泡；已收藏先把该条标签读出来再开编辑气泡。 */
  async function handleCollectCue(targetCue: CueRow, anchor: HTMLElement) {
    if (!subtitle || !row) {
      return;
    }
    if (!collectedCues.has(targetCue.index)) {
      setCollectBubble({
        cue: targetCue,
        anchor,
        mode: "create",
        tags: [],
        collectionId: null,
      });
      return;
    }

    try {
      const rows = await collectionApi.list({ sourceMediaId: row.id });
      const found = rows.find(
        (item) =>
          item.cueIndex === targetCue.index && item.subtitleId === subtitle.id,
      );
      if (!found) {
        // 这条已经在收藏夹里被删掉了：星标刷回空心，按收藏重新走。
        markCollected(targetCue.index, false);
        setCollectBubble({
          cue: targetCue,
          anchor,
          mode: "create",
          tags: [],
          collectionId: null,
        });
        return;
      }
      setCollectBubble({
        cue: targetCue,
        anchor,
        mode: "edit",
        tags: found.tags.map((tag) => tag.name),
        collectionId: found.id,
      });
    } catch {
      // 错误提示已由 api 层统一处理。
    }
  }

  async function submitCollect(tags: string[]) {
    if (!collectBubble || !subtitle) {
      return;
    }
    setCollectBusy(true);
    try {
      if (collectBubble.mode === "create") {
        await collectionApi.toggle(subtitle.id, collectBubble.cue.index, tags);
        markCollected(collectBubble.cue.index, true);
        toast.success("已收藏");
      } else if (collectBubble.collectionId != null) {
        await collectionApi.updateTags(collectBubble.collectionId, tags);
        toast.success("已更新标签");
      }
      setCollectBubble(null);
      bumpImport();
    } catch {
      // 错误提示已由 api 层统一处理；编辑期间该条被删时把星标刷新回来。
      if (collectBubble.mode === "edit") {
        collectionApi
          .collectedCues(subtitle.id)
          .then((indices) => setCollectedCues(new Set(indices)))
          .catch(() => {});
      }
    } finally {
      setCollectBusy(false);
    }
  }

  async function removeCollected() {
    if (!collectBubble || !subtitle) {
      return;
    }
    setCollectBusy(true);
    try {
      if (collectBubble.collectionId != null) {
        await collectionApi.remove([collectBubble.collectionId]);
      } else {
        await collectionApi.toggle(subtitle.id, collectBubble.cue.index, []);
      }
      markCollected(collectBubble.cue.index, false);
      toast.success("已取消收藏");
      setCollectBubble(null);
      bumpImport();
    } catch {
      // 错误提示已由 api 层统一处理。
    } finally {
      setCollectBusy(false);
    }
  }

  // ---- 字幕抽屉（M-07，只在手机竖屏） ----

  /*
   * 抽屉不再靠平移「收起一半」：手机上画面按真实画幅贴在顶部，
   * 列表直接接在画面下沿铺到控制条，所以把手只负责展开 / 收起设置区。
   */
  function toggleDrawer() {
    setDrawerOpen((value) => !value);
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
    setPref("subtitle.offset_ms", String(next));
  }

  function resetOffset() {
    if (offsetMs === 0) {
      return;
    }
    setOffsetMs(0);
    setPref("subtitle.offset_ms", "0");
  }

  /** 单句循环中用户改变位置（拖动、快进、换素材恢复）后，重新锁定目标句。 */
  function syncSentenceTarget(ms: number) {
    if (loopModeRef.current !== "sentence" || cuesRef.current.length === 0) {
      return;
    }
    sentenceIndexRef.current = findCueIndexAt(
      cuesRef.current,
      Math.round(ms),
      offsetRef.current,
    );
  }

  /** 按当前播放时间定位所属句，再前进 / 后退一句；第一句往前回到素材开头。 */
  function jumpCue(delta: number) {
    const list = cuesRef.current;
    if (list.length === 0) {
      toast.info("这个素材还没有字幕句");
      return;
    }
    const element = videoRef.current;
    if (!element) {
      return;
    }
    const nowMs = Math.round(element.currentTime * 1000);
    // 用时间实时定位，不依赖可能滞后的高亮状态；句间空隙算作上一句。
    const current = findCueIndexAt(list, nowMs, offsetRef.current);
    const target = current + delta;

    if (target < 0) {
      cancelHold();
      element.currentTime = 0;
      setCurrentMs(0);
      setScrubMs(null);
      lastWriteRef.current = 0;
      const index = findCueIndexAt(list, 0, offsetRef.current);
      activeCueRef.current = index;
      sentenceIndexRef.current = index;
      setActiveCue(index);
      return;
    }

    const index = Math.min(list.length - 1, target);
    seekToCue(list[index], { keepPlayState: true });
  }

  /** 全屏（M-08）：手机上锁横屏 + 隐藏系统栏；桌面交给浏览器全屏 API。 */
  async function toggleFullscreen() {
    if (compact) {
      setFullscreen((value) => !value);
      return;
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch (err) {
      console.warn("[player] fullscreen failed", err);
      toast.info("当前环境不支持全屏");
    }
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
    // 单句循环的句末留白里按播放：视为暂停，停在句首，等再按一次继续。
    if (holdActiveRef.current) {
      const restart = holdStartRef.current;
      cancelHold();
      element.currentTime = restart / 1000;
      setCurrentMs(restart);
      setPlaying(false);
      return;
    }
    if (element.paused) {
      void element.play().catch(handlePlayRejection);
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

  /**
   * 复制当前句并打开翻译站点（桌面端，一个动作两件事）。
   * 句子的定位规则和上下句跳转一致：按当前播放时间取所属句，句间空隙算上一句；
   * 播放中先暂停——句子已经送到浏览器，音频不该在后台继续走。
   */
  async function translateCurrentCue() {
    const element = videoRef.current;
    const list = cuesRef.current;
    if (list.length === 0) {
      toast.info("这个素材还没有字幕句");
      return;
    }
    const index = findCueIndexAt(
      list,
      Math.round((element?.currentTime ?? currentMs / 1000) * 1000),
      offsetRef.current,
    );
    const cue = index >= 0 ? list[index] : undefined;
    const text = cue ? cleanCueText(cue.text) : "";
    if (!text) {
      toast.info("当前时间点没有可复制的字幕句");
      return;
    }
    const target = buildTranslateUrl(getPref("translate.url_template"), text);
    if (!target) {
      toast.error("先在「设置 · 翻译」里填一个 http(s) 网址模板");
      return;
    }
    // 连按会开一堆标签页，1.5s 内只认第一下。
    const now = Date.now();
    if (now - lastTranslateRef.current < 1500) {
      return;
    }
    lastTranslateRef.current = now;

    if (element && !element.paused) {
      element.pause();
    }

    const copied = await copyText(text);
    try {
      await openInBrowser(target.url);
    } catch {
      toast.error(
        copied ? "打开浏览器失败，句子已复制" : "打开浏览器失败，也没能复制句子",
      );
      return;
    }
    if (!copied) {
      toast.info("已在浏览器打开，但复制到剪贴板失败，请手动选中句子");
    } else if (target.degraded) {
      toast.success("已复制当前句，已打开翻译站点（这句没带进网址，需粘贴）");
    } else {
      toast.success("已复制当前句，已在浏览器打开翻译");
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
    setFailReason(null);
    setUnsupported(false);
    if (src) {
      requestAnimationFrame(() => videoRef.current?.load());
      return;
    }
    const resolved = await resolveMediaSrc(media.path).catch(() => null);
    if (resolved) {
      setSrc(resolved);
    } else {
      failWith("无法解析播放地址（数据目录可能已变更）");
    }
  }

  /**
   * 统一的失败落地：把原因带出来，避免所有异常都显示成「副本已损坏」。
   */
  function failWith(reason: string) {
    setFailReason(reason);
    setFailed(true);
  }

  /**
   * `play()` 的拒绝不等于文件有问题：
   * - AbortError：play() 还没兑现就被 pause() / 换源 / seek 打断，是很常见的控制流；
   * - NotAllowedError：自动播放策略拦截。
   * 这两种都只影响这一次播放，不能落到「副本已损坏」的占位上。
   */
  function handlePlayRejection(error: unknown) {
    const name = error instanceof DOMException ? error.name : "";
    if (name === "AbortError" || name === "NotAllowedError") {
      return;
    }
    console.warn("[player] play() rejected", error);
    failWith(`播放请求失败：${name || String(error)}`);
  }

  /** 播放失败时区分「格式不支持」与一般错误，前者落库避免重复尝试。 */
  function handleMediaError(element: HTMLVideoElement) {
    const code = element.error?.code ?? 0;
    const message = element.error?.message ?? "";
    console.warn("[player] media error", code, message, element.currentSrc);
    // 1 = MEDIA_ERR_ABORTED：加载被中断（暂停 / 换源 / 关页面都会走到这里），文件本身没坏。
    if (code === 1) {
      return;
    }
    // 3 = MEDIA_ERR_DECODE，4 = MEDIA_ERR_SRC_NOT_SUPPORTED
    if (code === 3 || code === 4) {
      setFailReason(
        `错误码 ${code}${message ? `：${message}` : ""}（容器或编码不受支持）`,
      );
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
      failWith(`错误码 ${code}${message ? `：${message}` : ""}`);
      return;
    }
    void mediaApi
      .check(media.id)
      .then((intact) => {
        if (intact) {
          failWith(
            `错误码 ${code}${message ? `：${message}` : ""}（副本仍在，属于读取中断）`,
          );
        } else {
          markLost();
        }
      })
      .catch(() => failWith(`错误码 ${code}${message ? `：${message}` : ""}`));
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
    setFailReason(null);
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
    setFailReason(null);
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
    syncSentenceTarget(target);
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
    syncSentenceTarget(next * 1000);
  }

  /** 变速：`silent` 供滑杆拖动使用；写库交给 prefs store 的 300ms 去抖。 */
  function setPlaybackSpeed(next: number, silent = false) {
    const value = clampSpeed(next);
    if (Math.abs(value - speed) < 0.001) {
      return;
    }
    setSpeed(value);
    if (!silent) {
      showFlash("info", `语速 ${formatSpeed(value)}`, "变速不变调");
    }
    setPref("playback.speed", value.toFixed(2));
  }

  /** 1.5s 浮层提示：切换循环、设 A/B 都用它，不打断播放。 */
  function showFlash(tone: "info" | "warn", text: string, sub?: string) {
    if (flashTimerRef.current != null) {
      window.clearTimeout(flashTimerRef.current);
    }
    setFlash({ id: Date.now(), tone, text, sub });
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null;
      setFlash(null);
    }, 1500);
  }

  /** 取消单句留白；返回取消前是否正处于留白中。 */
  function cancelHold(): boolean {
    if (holdTimerRef.current != null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    const active = holdActiveRef.current;
    holdActiveRef.current = false;
    return active;
  }

  /** 句末留白：暂停 gap 毫秒后回到句首继续，形成真实的句间间隔。 */
  function startSentenceHold(element: HTMLVideoElement, startMs: number) {
    if (holdActiveRef.current) {
      return;
    }
    holdActiveRef.current = true;
    holdStartRef.current = startMs;
    element.pause();
    // 留白期间保持「播放中」的界面状态，避免播放键图标与高亮闪烁。
    const gap = Math.min(500, Math.max(0, gapRef.current));
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      const next = videoRef.current;
      if (!next || !holdActiveRef.current) {
        return;
      }
      holdActiveRef.current = false;
      next.currentTime = startMs / 1000;
      setCurrentMs(startMs);
      void next.play().catch(handlePlayRejection);
    }, gap);
  }

  /** 循环边界判定：单句看句末、A-B 看 B 点，越界即回起点。 */
  function checkLoopBoundary(element: HTMLVideoElement) {
    const mode = loopModeRef.current;
    const ms = element.currentTime * 1000;

    if (mode === "sentence") {
      const list = cuesRef.current;
      const cue = list[sentenceIndexRef.current];
      if (!cue) {
        return;
      }
      const start = Math.max(0, cue.startMs + offsetRef.current);
      const end = Math.max(start, cue.endMs + offsetRef.current);
      if (ms >= end - 12) {
        startSentenceHold(element, start);
      }
      return;
    }

    if (mode === "ab") {
      const a = abARef.current;
      const b = abBRef.current;
      if (a == null || b == null || b <= a) {
        return;
      }
      // 越过 B 点，或用户拖到 A 点之前，都拉回 A 点。
      if (ms >= b - 12 || ms < a - 400) {
        loopJump(a);
      }
    }
  }

  /** 跳回循环起点；250ms 内只跳一次，避免 currentTime 尚未落地时重复触发。 */
  function loopJump(targetMs: number) {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    const now = performance.now();
    if (now - lastLoopJumpRef.current < 250) {
      return;
    }
    lastLoopJumpRef.current = now;
    const target = Math.max(0, targetMs);
    element.currentTime = target / 1000;
    setCurrentMs(target);
  }

  /** 应用循环模式：写偏好、维护媒体元素 loop、处理留白与 A-B 起点对齐。 */
  function applyLoopMode(next: LoopMode, announce = true) {
    const wasHolding = cancelHold();
    const element = videoRef.current;
    setLoopMode(next);
    loopModeRef.current = next;
    setPref("playback.loop_mode", next);

    // 从单句留白里退出时继续播，避免停在句末不动。
    if (wasHolding && element && next !== "sentence") {
      void element.play().catch(() => {});
    }

    const a = abARef.current;
    const b = abBRef.current;
    if (next === "ab" && element && a != null && b != null && b > a) {
      const ms = element.currentTime * 1000;
      if (ms < a || ms >= b) {
        loopJump(a);
      }
    }

    if (next === "sentence" && element) {
      // 进入单句循环时锁定当前句，之后只随用户的跳转改变。
      const index = findCueIndexAt(
        cuesRef.current,
        Math.round(element.currentTime * 1000),
        offsetRef.current,
      );
      sentenceIndexRef.current = index;
    }

    if (announce) {
      let sub = LOOP_HINT[next];
      if (next === "sentence" && cuesRef.current.length === 0) {
        sub = "这个素材还没有字幕句，先加载字幕";
      }
      if (next === "ab" && (a == null || b == null)) {
        sub = "先按 A 设起点、B 设终点";
      }
      showFlash("info", LOOP_LABEL[next], sub);
    }
  }

  
  /** 设 A 点：自动吸附最近的句子边界；落在旧 B 之后时清掉旧 B。 */
  function setPointA() {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    const raw = Math.round(element.currentTime * 1000);
    const snapped = snapToCueBoundary(cuesRef.current, raw, offsetRef.current);
    const value = Math.max(0, snapped.ms);
    let note =
      snapped.edge === "start"
        ? "已吸附到句首"
        : snapped.edge === "end"
          ? "已吸附到句尾"
          : undefined;

    const b = abBRef.current;
    if (b != null && value >= b) {
      setAbB(null);
      abBRef.current = null;
      // B 点作废后区间不完整，先退回不循环，等重新设 B 再自动开启。
      if (loopModeRef.current === "ab") {
        applyLoopMode("none", false);
      }
      note = "原 B 点在 A 之前，已清除，请重新设 B";
    }

    setAbA(value);
    abARef.current = value;

    if (abBRef.current != null && abBRef.current > value) {
      applyLoopMode("ab", false);
      showFlash("info", `A 点 ${formatTime(value)}`, note ?? "A-B 循环已开启");
      return;
    }
    showFlash("info", `A 点 ${formatTime(value)}`, note ?? "再按 B 设终点");
  }

  /** 设 B 点：必须晚于 A；设完即进入 A-B 循环。 */
  function setPointB() {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    const a = abARef.current;
    if (a == null) {
      showFlash("warn", "请先设 A 点", "按 A 记录区间起点");
      return;
    }
    const raw = Math.round(element.currentTime * 1000);
    const snapped = snapToCueBoundary(cuesRef.current, raw, offsetRef.current);
    if (snapped.ms <= a) {
      showFlash("warn", "B 点需在 A 点之后", `A 点在 ${formatTime(a)}`);
      return;
    }
    setAbB(snapped.ms);
    abBRef.current = snapped.ms;
    applyLoopMode("ab", false);
    const note =
      snapped.edge === "start"
        ? "已吸附到句首"
        : snapped.edge === "end"
          ? "已吸附到句尾"
          : undefined;
    showFlash("info", `B 点 ${formatTime(snapped.ms)}`, note ?? "A-B 循环已开启");
  }

  /** 清除 A/B 两点；若正在 A-B 循环则退回不循环。 */
  function clearAB() {
    if (abARef.current == null && abBRef.current == null) {
      return;
    }
    setAbA(null);
    setAbB(null);
    abARef.current = null;
    abBRef.current = null;
    if (loopModeRef.current === "ab") {
      applyLoopMode("none", false);
    }
    showFlash("info", "已清除 A-B 区间", "恢复整段连续播放");
  }

  /** 画面字幕整体开关：只影响画面，右侧时间轴与高亮保持原样。 */
  function toggleCaption() {
    const next = !captionOn;
    setCaptionOn(next);
    setPref("subtitle.show", next ? "true" : "false");
  }

  /** 字号按 小 → 中 → 大 循环，选择写入偏好，换素材与重启后沿用。 */
  function cycleCaptionSize() {
    const next =
      CAPTION_SIZES[(CAPTION_SIZES.indexOf(captionSize) + 1) % CAPTION_SIZES.length];
    setCaptionSize(next);
    setPref("subtitle.font_size", next);
    toast.info(`画面字幕字号：${CAPTION_SIZE_LABEL[next]}`);
  }

  /** 把当前位置写回库内；`force` 为 false 时按 3s 节流后的调用方自行判断。 */
  function saveProgress(force = false) {
    const element = videoRef.current;
    const media = rowRef.current;
    if (!element || !media || !rememberRef.current) {
      return;
    }
    // 单句循环的句末留白是程序暂停，不当作一次真实停止写进度。
    if (holdActiveRef.current) {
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
    setPref("player.subtitle_width", String(next));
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
        <div className="state-block" role="status" aria-live="polite">
          <FileWarning size={24} />
          <div>正在校验素材副本</div>
          <small>确认应用目录里的副本还在，再打开播放器</small>
        </div>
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

  // A-B 区间在进度条上的位置；两点齐备且顺序正确才高亮。
  const abReady = abA != null && abB != null && abB > abA;
  const abLeftPct =
    abReady && totalMs > 0
      ? Math.min(100, Math.max(0, (abA! / totalMs) * 100))
      : 0;
  const abWidthPct =
    abReady && totalMs > 0
      ? Math.min(100 - abLeftPct, ((abB! - abA!) / totalMs) * 100)
      : 0;
  const cuesReady = cues.length > 0;

  // 控制条里可复用的片段：桌面直接铺在行里，窄屏收进「更多」弹层（M-05）。
  const abGroupJsx = (
    <div className="ab-group">
      <button
        type="button"
        className={`ab-btn${abA != null ? " is-set" : ""}`}
        title="设 A 点（A，自动吸附句子边界）"
        onClick={setPointA}
      >
        设 A
      </button>
      <button
        type="button"
        className={`ab-btn${abB != null ? " is-set" : ""}`}
        title="设 B 点（B，自动吸附句子边界）"
        onClick={setPointB}
      >
        设 B
      </button>
      <button
        type="button"
        className="ab-btn ab-btn--clear"
        title="清除 A-B 区间（X）"
        disabled={abA == null && abB == null}
        onClick={clearAB}
      >
        清除
      </button>
    </div>
  );

  const volumeJsx = (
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
  );

  const captionToggleJsx = (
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
  );

  const captionSizeJsx = (
    <button
      type="button"
      className="caption-size"
      title="画面字幕字号：小 / 中 / 大（点击切换）"
      disabled={!captionAvailable || !captionOn}
      onClick={cycleCaptionSize}
    >
      {CAPTION_SIZE_LABEL[captionSize]}
    </button>
  );

  /** 复制当前句并打开翻译站点：只在桌面端出现。 */
  const translateJsx = !android && (
    <button
      type="button"
      className="console-icon"
      title={
        cuesReady
          ? "复制当前句并打开翻译网站（可在设置里改网址）"
          : "这个素材没有字幕句，无法复制"
      }
      aria-label="复制当前句并打开翻译网站"
      disabled={!cuesReady}
      onClick={() => void translateCurrentCue()}
    >
      <Languages size={15} />
    </button>
  );

  return (
    <div
      className={`player-page${resizing ? " is-resizing" : ""}${
        scrubMs !== null ? " is-scrubbing" : ""
      }${landscape ? " is-landscape" : ""}${
        fullscreen ? " is-fullscreen" : ""
      }`}
      style={
        {
          "--panel-w": `${panelWidth}px`,
          "--console-h": `${consoleH}px`,
          "--video-ratio": videoRatio ?? 16 / 9,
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
                  // 单句留白是程序暂停：界面保持「播放中」，也不写进度。
                  if (holdActiveRef.current) {
                    return;
                  }
                  setPlaying(false);
                  saveProgress(true);
                }}
                onTimeUpdate={(event) => {
                  const element = event.currentTarget;
                  // 留白期间冻结时间与高亮，避免句子跳到下一句、切换闪烁。
                  if (holdActiveRef.current) {
                    return;
                  }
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
                  // 记下真实画幅：手机竖屏的画面区按它定高，避免上下留出大片黑边。
                  if (element.videoWidth > 0 && element.videoHeight > 0) {
                    setVideoRatio(element.videoWidth / element.videoHeight);
                  }
                  // 副本恢复后从丢失位置续播，不再走「按上次进度恢复」。
                  const resumeAt = resumeAtRef.current;
                  if (resumeAt != null) {
                    resumeAtRef.current = null;
                    restoredRef.current = true;
                    element.currentTime = resumeAt / 1000;
                    setCurrentMs(resumeAt);
                    lastWriteRef.current = resumeAt;
                    syncSentenceTarget(resumeAt);
                    void element.play().catch(() => {});
                    return;
                  }
                  // 恢复上次位置：有句序号时从该句开头起（字幕接入后），否则按毫秒。
                  const media = rowRef.current;
                  // 从收藏夹带句序号进来：优先按句定位，忽略记忆位置。
                  if (pendingCueRef.current != null) {
                    restoredRef.current = true;
                    maybeJumpToCue();
                    return;
                  }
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
                    syncSentenceTarget(target);
                  }
                }}
                onError={(event) => handleMediaError(event.currentTarget)}
                onEnded={(event) => {
                  setPlaying(false);
                  // 素材本身就在循环区间内结束（例如 B 点贴到片尾）时手动回起点。
                  const element = event.currentTarget;
                  const mode = loopModeRef.current;
                  const target =
                    mode === "sentence"
                      ? cuesRef.current[sentenceIndexRef.current]?.startMs
                      : mode === "ab"
                        ? abARef.current
                        : null;
                  if (target != null) {
                    element.currentTime = Math.max(
                      0,
                      mode === "sentence" ? target + offsetRef.current : target,
                    ) / 1000;
                    setCurrentMs(element.currentTime * 1000);
                    void element.play().catch(() => {});
                  }
                }}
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

              {/* 窄屏：点画面播放 / 暂停（桌面走 video 自己的 onClick） */}
              {compact && (
                <button
                  type="button"
                  className="stage-tap"
                  aria-label={playing ? "暂停" : "播放"}
                  onClick={togglePlay}
                />
              )}

              {!src && !failed && !probeBlocked && !lost && (
                <div className="stage-hint">正在打开副本…</div>
              )}

              {/* 画面下方当前句：与右侧高亮共用同一个当前句序号，偏移接入后自动同步 */}
              <StageCaption text={captionText} size={captionSize} />

              {/* 循环模式 / A-B 设置的非阻断浮层，1.5s 自动消失 */}
              {flash && (
                <div
                  key={flash.id}
                  className={`loop-flash is-${flash.tone}`}
                  role="status"
                >
                  <strong>{flash.text}</strong>
                  {flash.sub && <span>{flash.sub}</span>}
                </div>
              )}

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
                  {failReason && (
                    <span className="stage-notice">诊断：{failReason}</span>
                  )}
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

          <section className="console" ref={consoleRef}>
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
                {abReady && (
                  <span
                    className="ab-block"
                    style={{
                      left: `${abLeftPct}%`,
                      width: `${abWidthPct}%`,
                    }}
                  >
                    <i className="ab-flag ab-flag--a">A</i>
                    <i className="ab-flag ab-flag--b">B</i>
                  </span>
                )}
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

            <div className={`console-row${compact ? " is-compact" : ""}`}>
              <div className="console-transport">
                <Tooltip
                  content={
                    cuesReady
                      ? "上一句（↑）"
                      : "这个素材没有字幕句，上下句跳转不可用"
                  }
                >
                  <button
                    type="button"
                    className="console-icon"
                    aria-label="上一句"
                    title={
                      cuesReady ? "上一句（↑）" : "这个素材没有字幕句，上下句不可用"
                    }
                    disabled={!cuesReady}
                    onClick={() => jumpCue(-1)}
                  >
                    <SkipBack size={15} />
                  </button>
                </Tooltip>

                <button
                  type="button"
                  className="console-play"
                  title={playing ? "暂停" : "播放"}
                  onClick={togglePlay}
                >
                  {playing ? <Pause size={16} /> : <Play size={16} />}
                </button>

                <Tooltip
                  content={
                    cuesReady
                      ? "下一句（↓）"
                      : "这个素材没有字幕句，上下句跳转不可用"
                  }
                >
                  <button
                    type="button"
                    className="console-icon"
                    aria-label="下一句"
                    title={
                      cuesReady ? "下一句（↓）" : "这个素材没有字幕句，上下句不可用"
                    }
                    disabled={!cuesReady}
                    onClick={() => jumpCue(1)}
                  >
                    <SkipForward size={15} />
                  </button>
                </Tooltip>
              </div>

              <span className="console-time">
                {buffering && compact ? "缓冲中…" : formatTime(shownMs)}
                <span className="console-time-total">
                  {" / "}
                  {formatTime(durationMs)}
                </span>
              </span>

              {!compact && (abA != null || abB != null) && (
                <span className="ab-readout" aria-label="循环区间">
                  <span className="ab-readout-label">A-B</span>
                  <span className={`ab-chip${abA != null ? " is-set" : ""}`}>
                    A {abA != null ? formatTime(abA) : "—"}
                  </span>
                  <span className={`ab-chip${abB != null ? " is-set" : ""}`}>
                    B {abB != null ? formatTime(abB) : "—"}
                  </span>
                </span>
              )}

              {buffering && <span className="console-note">缓冲中…</span>}

              <span className="console-spacer" />

              <LoopControl
                mode={loopMode}
                open={loopMenuOpen}
                abReady={abA != null && abB != null && abB > abA}
                onOpenChange={setLoopMenuOpen}
                onSelect={(next) => {
                  applyLoopMode(next);
                  setLoopMenuOpen(false);
                }}
              />

              {!compact && (
                <>
                  {abGroupJsx}

                  <SpeedControl speed={speed} onChange={setPlaybackSpeed} />

                  {volumeJsx}

                  <div className="caption-ctl">
                    {captionToggleJsx}
                    {captionSizeJsx}
                  </div>

                  {translateJsx}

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
                    title="全屏（F）"
                    aria-label="全屏"
                    onClick={() => void toggleFullscreen()}
                  >
                    <Maximize2 size={14} />
                  </button>
                </>
              )}

              {compact && (
                <>
                  <SpeedControl speed={speed} onChange={setPlaybackSpeed} />
                  {captionToggleJsx}

                  <div className="console-more">
                    <button
                      type="button"
                      className={`console-icon${moreOpen ? " is-open" : ""}`}
                      aria-label="更多控制"
                      aria-haspopup="dialog"
                      aria-expanded={moreOpen}
                      onClick={() => setMoreOpen((value) => !value)}
                    >
                      <MoreHorizontal size={18} />
                    </button>

                    {moreOpen && (
                      <>
                        <div
                          className="more-backdrop"
                          onPointerDown={() => setMoreOpen(false)}
                        />
                        <div
                          className="more-pop"
                          role="dialog"
                          aria-label="更多控制"
                        >
                          <div className="more-head">
                            <span>更多控制</span>
                            <span className="more-time">
                              共 {formatTime(durationMs)}
                            </span>
                          </div>

                          <div className="more-row">
                            <span className="more-label">循环区间</span>
                            {abGroupJsx}
                          </div>

                          <div className="more-row">
                            <span className="more-label">音量</span>
                            {volumeJsx}
                          </div>

                          <div className="more-row">
                            <span className="more-label">画面字幕字号</span>
                            {captionSizeJsx}
                          </div>

                          <button
                            type="button"
                            className="more-item"
                            disabled={subtitleBusy || !row}
                            onClick={() => {
                              setMoreOpen(false);
                              void pickSubtitle();
                            }}
                          >
                            <Captions size={15} />
                            {subtitle ? "替换字幕文件" : "加载字幕文件"}
                          </button>

                          {!android && (
                            <button
                              type="button"
                              className="more-item"
                              disabled={!cuesReady}
                              onClick={() => {
                                setMoreOpen(false);
                                void translateCurrentCue();
                              }}
                            >
                              <Languages size={15} />
                              复制当前句并翻译
                            </button>
                          )}

                          <button
                            type="button"
                            className="more-item"
                            onClick={() => {
                              setMoreOpen(false);
                              void toggleFullscreen();
                            }}
                          >
                            {fullscreen ? (
                              <Minimize2 size={15} />
                            ) : (
                              <Maximize2 size={15} />
                            )}
                            {fullscreen ? "退出全屏" : "全屏"}
                            <span className="more-soon">
                              {fullscreen ? "横屏" : ""}
                            </span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </>
              )}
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
          autoFollow={autoFollow}
          offsetMs={offsetMs}
          onOffsetChange={changeOffset}
          onOffsetReset={resetOffset}
          onLoadSubtitle={() => void pickSubtitle()}
          onEncodingChange={(value) => void changeEncoding(value)}
          onSeekCue={(cue) => {
            seekToCue(cue);
            // 展开状态下点句子：跳过去的同时按偏好收起设置区，把列表还回来。
            if (drawerMode && drawerOpen && collapseDrawerOnTap) {
              setDrawerOpen(false);
            }
          }}
          collectedCues={collectedCues}
          onCollectCue={(targetCue, anchor) => {
            void handleCollectCue(targetCue, anchor);
          }}
          rootRef={drawerMode ? sheetRef : undefined}
          drawer={
            drawerMode
              ? {
                  open: drawerOpen,
                  onToggle: toggleDrawer,
                }
              : undefined
          }
        />

        {collectBubble && (
          <CollectBubble
            anchor={collectBubble.anchor}
            mode={collectBubble.mode}
            cueText={collectBubble.cue.text}
            initialTags={collectBubble.tags}
            busy={collectBusy}
            onClose={() => setCollectBubble(null)}
            onSubmit={(tags) => void submitCollect(tags)}
            onRemove={() => void removeCollected()}
          />
        )}
      </div>
    </div>
  );
}