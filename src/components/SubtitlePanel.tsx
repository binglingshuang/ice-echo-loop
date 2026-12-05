import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownToLine, Captions, FilePlus2 } from "lucide-react";
import type { CueRow, SubtitleRow } from "../api/types";
import { formatCueTime } from "../lib/subtitle";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";

interface SubtitlePanelProps {
  subtitle: SubtitleRow | null;
  cues: CueRow[];
  activeIndex: number;
  loading: boolean;
  busy: boolean;
  /** 临时开关：`seek` 为默认（单击跳转 / 双击连续），`play` 为互换。 */
  clickAction: "seek" | "play";
  onLoadSubtitle: () => void;
  onEncodingChange: (value: string) => void;
  /** 跳到该句起点并保持当前循环模式。 */
  onSeekCue: (cue: CueRow) => void;
  /** 从该句起连续播放（退出单句 / 整段循环）。 */
  onPlayFromCue: (cue: CueRow) => void;
  onToggleClickAction: () => void;
}

const ENCODING_OPTIONS = [
  { value: "auto", label: "编码：自动" },
  { value: "utf-8", label: "编码：UTF-8" },
  { value: "gbk", label: "编码：GBK" },
];

/** 用户滚动后暂停跟随的时长。 */
const FOLLOW_PAUSE_MS = 3000;
/** 程序化滚动后忽略滚动事件的窗口，避免自己把自己判成「用户滚动」。 */
const PROGRAMMATIC_GRACE_MS = 400;

export function SubtitlePanel({
  subtitle,
  cues,
  activeIndex,
  loading,
  busy,
  clickAction,
  onLoadSubtitle,
  onEncodingChange,
  onSeekCue,
  onPlayFromCue,
  onToggleClickAction,
}: SubtitlePanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [followPaused, setFollowPaused] = useState(false);
  const followPausedRef = useRef(false);
  const activeIndexRef = useRef(activeIndex);
  const resumeTimerRef = useRef<number | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const lastProgrammaticRef = useRef(0);
  activeIndexRef.current = activeIndex;
  followPausedRef.current = followPaused;

  /** 互换模式下单击要等一拍：先确认不是双击，避免连续播放先跑一遍再被跳转覆盖。 */
  function clearClickTimer() {
    if (clickTimerRef.current != null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  }

  function handleCueClick(cue: CueRow) {
    if (clickAction === "seek") {
      onSeekCue(cue);
      return;
    }
    clearClickTimer();
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      onPlayFromCue(cue);
    }, 200);
  }

  function handleCueDoubleClick(cue: CueRow) {
    clearClickTimer();
    if (clickAction === "seek") {
      onPlayFromCue(cue);
    } else {
      onSeekCue(cue);
    }
  }

  const virtualizer = useVirtualizer({
    count: cues.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 64,
    overscan: 10,
  });

  const hasBrokenChars = cues.some((cue) => cue.text.includes("\uFFFD"));

  function clearResumeTimer() {
    if (resumeTimerRef.current != null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
  }

  function scrollToCue(index: number) {
    if (index < 0 || index >= cues.length) {
      return;
    }
    lastProgrammaticRef.current = performance.now();
    virtualizer.scrollToIndex(index, { align: "center" });
  }

  function pauseFollow() {
    if (followPausedRef.current) {
      // 已经在暂停态时继续滚动，只顺延恢复时间。
    } else {
      followPausedRef.current = true;
      setFollowPaused(true);
    }
    clearResumeTimer();
    resumeTimerRef.current = window.setTimeout(() => {
      resumeTimerRef.current = null;
      followPausedRef.current = false;
      setFollowPaused(false);
      scrollToCue(activeIndexRef.current);
    }, FOLLOW_PAUSE_MS);
  }

  function resumeFollow() {
    clearResumeTimer();
    followPausedRef.current = false;
    setFollowPaused(false);
    scrollToCue(activeIndexRef.current);
  }

  // 当前句变化时滚到可视区中部；用户暂停跟随时不打扰。
  useEffect(() => {
    if (loading || followPausedRef.current || activeIndex < 0) {
      return;
    }
    scrollToCue(activeIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, cues.length, loading]);

  // 换了一份字幕（句数或内容变化）后重新测量行高。
  useEffect(() => {
    virtualizer.measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cues]);

  useEffect(() => clearResumeTimer, []);

  useEffect(() => clearClickTimer, []);

  function handleScroll() {
    if (cues.length === 0) {
      return;
    }
    if (performance.now() - lastProgrammaticRef.current < PROGRAMMATIC_GRACE_MS) {
      return;
    }
    pauseFollow();
  }

  const encodingValue = subtitle?.encoding ?? "auto";

  return (
    <aside className="subtitle-panel">
      <div className="panel-head">
        <span className="panel-title">字幕时间轴</span>
        <span className="panel-count">
          {subtitle ? `${cues.length} 句` : "未加载"}
        </span>
      </div>

      {subtitle && (
        <div className="panel-tools">
          <Select
            value={encodingValue}
            options={ENCODING_OPTIONS}
            ariaLabel="字幕编码"
            disabled={busy}
            onChange={onEncodingChange}
          />
          <Button
            size="sm"
            variant="ghost"
            icon={<FilePlus2 size={13} />}
            disabled={busy}
            onClick={onLoadSubtitle}
          >
            替换字幕
          </Button>
        </div>
      )}

      {hasBrokenChars && subtitle && (
        <div className="panel-note">
          当前编码下有异常字符，换一个编码试试（自动 / UTF-8 / GBK）
        </div>
      )}

      {loading && <div className="panel-empty">正在读取字幕…</div>}

      {!loading && !subtitle && (
        <div className="panel-empty">
          <Captions size={22} />
          <span>还没有可用字幕</span>
          <small>支持 srt / vtt / 带时间轴的 txt，加载后自动跟随播放</small>
          <Button
            size="sm"
            variant="secondary"
            icon={<FilePlus2 size={13} />}
            disabled={busy}
            onClick={onLoadSubtitle}
          >
            加载字幕
          </Button>
        </div>
      )}

      {!loading && subtitle && (
        <div className="cue-wrap">
          <div className="cue-list" ref={scrollRef} onScroll={handleScroll}>
            <div
              className="cue-body"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const cue = cues[virtualRow.index];
                const active = virtualRow.index === activeIndex;
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={virtualizer.measureElement}
                    className={`cue-row${active ? " active" : ""}`}
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleCueClick(cue)}
                    onDoubleClick={() => handleCueDoubleClick(cue)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        if (clickAction === "seek") {
                          onSeekCue(cue);
                        } else {
                          onPlayFromCue(cue);
                        }
                      }
                    }}
                  >
                    <span className="cue-bar" />
                    <div className="cue-main">
                      <div className="cue-top">
                        <span className="cue-idx">
                          {String(virtualRow.index + 1).padStart(2, "0")}
                        </span>
                        <span className="cue-time">
                          {formatCueTime(cue.startMs)}
                        </span>
                      </div>
                      <span className="cue-text">{cue.text}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {followPaused && (
            <button
              type="button"
              className="follow-pill"
              onClick={resumeFollow}
            >
              <ArrowDownToLine size={12} />
              已暂停跟随 · 回到当前句
            </button>
          )}
        </div>
      )}

      {subtitle && (
        <div className="panel-foot">
          <span>
            {clickAction === "seek"
              ? "单击跳转 · 双击连续播放"
              : "单击连续播放 · 双击跳转"}
          </span>
          <button
            type="button"
            className="panel-foot-switch"
            title="临时开关，正式设置项在 D-36 接入"
            onClick={onToggleClickAction}
          >
            互换
          </button>
        </div>
      )}
    </aside>
  );
}