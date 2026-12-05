import {
  ArrowLeft,
  AudioWaveform,
  ChevronRight,
  FileAudio,
  FileVideo,
  Minus,
  Square,
  X,
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { navigate, type Route } from "../app/router";
import { useTitleStore } from "../ui/titleStore";

interface TitleBarProps {
  breadcrumb: string[];
  backTo?: Route;
}

export function TitleBar({ breadcrumb, backTo }: TitleBarProps) {
  const appWindow = getCurrentWindow();
  const media = useTitleStore((state) => state.media);
  const kind = useTitleStore((state) => state.kind);

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="brand">
        <div className="logo">
          <AudioWaveform size={13} strokeWidth={2.2} />
        </div>
        <span className="brand-name">EchoLoop</span>
        <span className="brand-ver">0.1</span>
      </div>

      {backTo && (
        <button
          type="button"
          className="tb-back"
          onClick={() => navigate(backTo)}
        >
          <ArrowLeft size={14} />
          <span>返回</span>
        </button>
      )}

      <div className="crumb">
        <ChevronRight size={13} />
        {breadcrumb.map((item, index) => (
          <span key={item} className={index === breadcrumb.length - 1 ? "on" : ""}>
            {item}
          </span>
        ))}
      </div>

      {/* 当前素材名：超长标题在这里省略，悬停看全文（D-41） */}
      {media && (
        <div className="file-chip" title={media}>
          <span className="file-chip-dot" aria-hidden="true" />
          {kind === "audio" ? <FileAudio size={13} /> : <FileVideo size={13} />}
          <span className="file-chip-name">{media}</span>
        </div>
      )}

      <div className="tb-right">
        <div className="win-controls">
          <button
            type="button"
            title="最小化"
            onClick={() => void appWindow.minimize().catch(() => {})}
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            title="最大化"
            onClick={() => void appWindow.toggleMaximize().catch(() => {})}
          >
            <Square size={13} />
          </button>
          <button
            type="button"
            className="close"
            title="关闭"
            onClick={() => void appWindow.close().catch(() => {})}
          >
            <X size={13} />
          </button>
        </div>
      </div>
    </header>
  );
}