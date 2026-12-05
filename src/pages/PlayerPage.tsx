import { useEffect, useRef, useState } from "react";
import { FileWarning, Pause, Play } from "lucide-react";
import { mediaApi, type MediaRow } from "../api";
import { navigate } from "../app/router";
import { resolveMediaSrc } from "../lib/mediaSrc";
import { Button } from "../ui/Button";

interface PlayerPageProps {
  id: string;
}

type CopyState = "checking" | "ready" | "missing";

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
  const videoRef = useRef<HTMLVideoElement>(null);

  // 直接粘贴地址或刷新进入播放页时，也要先确认副本还在。
  useEffect(() => {
    if (isDemo) {
      return;
    }
    let disposed = false;
    setCopyState("checking");
    setFailed(false);
    setSrc(null);
    setRow(null);
    setPlaying(false);
    setCurrentMs(0);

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

  if (isDemo) {
    return (
      <div className="player-page">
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
      <div className="player-page">
        <div className="empty">正在校验素材副本…</div>
      </div>
    );
  }

  if (copyState === "missing" || !row) {
    return (
      <div className="player-page">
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

  return (
    <div className="player-page">
      <div className="player-card">
        <div className={`stage${media.type === "audio" ? " stage--audio" : ""}`}>
          {media.type === "audio" && (
            <div className="audio-visual">
              <span className="audio-visual-note">♪</span>
              <strong>{media.title}</strong>
            </div>
          )}

          <video
            ref={videoRef}
            className={`media-el${media.type === "audio" ? " media-el--audio" : ""}`}
            src={src ?? undefined}
            preload="metadata"
            onClick={togglePlay}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onTimeUpdate={(event) =>
              setCurrentMs(event.currentTarget.currentTime * 1000)
            }
            onLoadedMetadata={(event) => {
              const seconds = event.currentTarget.duration;
              if (Number.isFinite(seconds) && seconds > 0) {
                setDurationMs(Math.round(seconds * 1000));
              }
            }}
            onError={() => setFailed(true)}
            onEnded={() => setPlaying(false)}
          />

          {!src && !failed && <div className="stage-hint">正在打开副本…</div>}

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

        <div className="channel-bar">
          <button
            type="button"
            className="channel-play"
            title={playing ? "暂停" : "播放"}
            onClick={togglePlay}
          >
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          <span className="channel-time">
            {formatTime(currentMs)} / {formatTime(durationMs)}
          </span>
          <span className="channel-hint">
            播放通道自检：控制条、分栏与字幕在 D-16 / D-17 接入
          </span>
        </div>
      </div>
    </div>
  );
}