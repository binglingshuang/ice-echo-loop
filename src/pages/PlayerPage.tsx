import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Captions,
  FileWarning,
  Maximize2,
  Pause,
  Play,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { mediaApi, prefApi, type MediaRow } from "../api";
import { navigate } from "../app/router";
import { resolveMediaSrc } from "../lib/mediaSrc";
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
  rowRef.current = row;

  // 音量与静音同步到媒体元素。
  useEffect(() => {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    element.volume = volume;
    element.muted = muted;
  }, [volume, muted]);

  // 变速保持音高（`preservesPitch`），语速按偏好跨素材沿用。
  useEffect(() => {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    element.playbackRate = speed;
    element.preservesPitch = true;
  }, [speed]);

  useEffect(() => {
    const element = videoRef.current;
    if (element) {
      element.loop = loopAll;
    }
  }, [loopAll]);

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
        case "ArrowDown":
          event.preventDefault();
          toast.info("还没有字幕句，上下句跳转在 D-22 之后可用");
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
        void mediaApi
          .setProgress(previous.id, Math.round(element.currentTime * 1000), null)
          .catch(() => {});
      }
    }

    restoredRef.current = false;
    lastWriteRef.current = 0;
    setCopyState("checking");
    setFailed(false);
    setSrc(null);
    setRow(null);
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

  function togglePlay() {
    const element = videoRef.current;
    if (!element) {
      return;
    }
    if (element.paused) {
      void element.play().catch(() => setFailed(true));
    } else {
      element.pause();
    }
  }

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

  /** 把当前位置写回库内；`force` 为 false 时按 3s 节流后的调用方自行判断。 */
  function saveProgress(force = false) {
    const element = videoRef.current;
    const media = rowRef.current;
    if (!element || !media || !rememberRef.current) {
      return;
    }
    const ms = Math.round(element.currentTime * 1000);
    if (!Number.isFinite(ms) || ms < 0) {
      return;
    }
    if (!force && Math.abs(ms - lastWriteRef.current) < 3000) {
      return;
    }
    lastWriteRef.current = ms;
    // 字幕尚未接入，句序号先传 null；D-22 之后改为当前句下标。
    void mediaApi.setProgress(media.id, ms, null).catch(() => {});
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
        void mediaApi.setProgress(media.id, ms, null).catch(() => {});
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

  const totalMs = durationMs > 0 ? durationMs : 0;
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
                <div className="audio-visual">
                  <span className="audio-visual-note">♪</span>
                  <strong>{media.title}</strong>
                </div>
              )}

              <video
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
                  setCurrentMs(element.currentTime * 1000);
                  if (element.paused) {
                    return;
                  }
                  const ms = Math.round(element.currentTime * 1000);
                  if (Math.abs(ms - lastWriteRef.current) >= 3000) {
                    lastWriteRef.current = ms;
                    const media = rowRef.current;
                    if (media && rememberRef.current) {
                      void mediaApi.setProgress(media.id, ms, null).catch(() => {});
                    }
                  }
                }}
                onLoadedMetadata={(event) => {
                  const element = event.currentTarget;
                  const seconds = element.duration;
                  if (Number.isFinite(seconds) && seconds > 0) {
                    setDurationMs(Math.round(seconds * 1000));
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
                onError={() => setFailed(true)}
                onEnded={() => setPlaying(false)}
                onWaiting={() => setBuffering(true)}
                onPlaying={() => setBuffering(false)}
                onCanPlay={() => setBuffering(false)}
                onProgress={(event) => {
                  const ranges = event.currentTarget.buffered;
                  if (ranges.length > 0) {
                    setBufferedMs(ranges.end(ranges.length - 1) * 1000);
                  }
                }}
              />

              {!src && !failed && (
                <div className="stage-hint">正在打开副本…</div>
              )}

              {failed && (
                <div className="stage-error">
                  <FileWarning size={22} />
                  <span>无法播放这个文件</span>
                  <small>
                    副本可能已损坏，或当前系统不支持该编码；可回到素材库重新导入
                  </small>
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

        <aside className="subtitle-panel">
          <div className="panel-head">
            <span className="panel-title">字幕时间轴</span>
            <span className="panel-count">未加载</span>
          </div>

          <div className="panel-empty">
            <Captions size={22} />
            <span>还没有可用字幕</span>
            <small>字幕解析与高亮在 D-22 之后接入，这里先占位</small>
          </div>

          <div className="panel-foot">点击字幕跳转播放</div>
        </aside>
      </div>
    </div>
  );
}