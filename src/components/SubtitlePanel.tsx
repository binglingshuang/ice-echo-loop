import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, Ref } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownToLine, Captions, FilePlus2, Star } from "lucide-react";
import type { CueRow, SubtitleRow } from "../api/types";
import { formatCueTime, formatOffset } from "../lib/subtitle";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";

interface SubtitlePanelProps {
  subtitle: SubtitleRow | null;
  cues: CueRow[];
  activeIndex: number;
  loading: boolean;
  busy: boolean;
  /** 字幕整体偏移，单位毫秒。 */
  offsetMs: number;
  /** 自动滚动跟随（设置页可关）。关闭后不滚动、也不出现「暂停跟随」浮标。 */
  autoFollow: boolean;
  onOffsetChange: (deltaMs: number) => void;
  onOffsetReset: () => void;
  onLoadSubtitle: () => void;
  onEncodingChange: (value: string) => void;
  /** 点击句子跳到该句起点并继续播放。 */
  onSeekCue: (cue: CueRow) => void;
  /** 当前字幕下已收藏的句序号，`Set` 让虚拟列表每行 O(1) 查询。 */
  collectedCues: Set<number>;
  /** 点星：未收藏开收藏气泡、已收藏开编辑气泡，锚点用于定位气泡。 */
  onCollectCue: (cue: CueRow, anchor: HTMLElement) => void;
  /** 抽屉模式（手机竖屏）：给 aside 挂 ref、顶部把手与展开开关。为空时是普通侧栏。 */
  rootRef?: Ref<HTMLElement>;
  drawer?: {
    open: boolean;
    onToggle: () => void;
  };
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
/**
 * 点击句子的位移容差（M-09）：手指按下到抬起走过 8px 以上就当成滚动，
 * 不触发跳句；桌面端鼠标点击同理，比 `click` 更不容易把拖动误判成点击。
 */
const TAP_SLOP_PX = 8;

export function SubtitlePanel({
  subtitle,
  cues,
  activeIndex,
  loading,
  busy,
  autoFollow,
  offsetMs,
  onOffsetChange,
  onOffsetReset,
  onLoadSubtitle,
  onEncodingChange,
  onSeekCue,
  collectedCues,
  onCollectCue,
  rootRef,
  drawer,
}: SubtitlePanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [followPaused, setFollowPaused] = useState(false);
  const followPausedRef = useRef(false);
  /** 一次手指 / 鼠标按压的起点，用来区分「点」与「滚动」（M-09）。 */
  const tapRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const activeIndexRef = useRef(activeIndex);
  const resumeTimerRef = useRef<number | null>(null);
  const lastProgrammaticRef = useRef(0);
  activeIndexRef.current = activeIndex;
  followPausedRef.current = followPaused;

  const virtualizer = useVirtualizer({
    count: cues.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 64,
    overscan: 10,
  });

  // 10 万句量级时这次扫描不能跟着高亮一起每次重算，只随字幕内容变化。
  const hasBrokenChars = useMemo(
    () => cues.some((cue) => cue.text.includes("\uFFFD")),
    [cues],
  );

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

  // 当前句变化时滚到可视区中部；用户暂停跟随或全局关闭跟随时不打扰。
  useEffect(() => {
    if (!autoFollow || loading || followPausedRef.current || activeIndex < 0) {
      return;
    }
    scrollToCue(activeIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, cues.length, loading, autoFollow]);

  // 设置页关掉自动跟随后立刻停止跟随，并收起浮标。
  useEffect(() => {
    if (!autoFollow) {
      clearResumeTimer();
      followPausedRef.current = false;
      setFollowPaused(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFollow]);

  // 换了一份字幕（句数或内容变化）后重新测量行高。
  useEffect(() => {
    virtualizer.measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cues]);

  // 旋屏（竖屏上下结构 ↔ 横屏双栏）或拖窗口会改列宽，句子换行后行高随之变化：
  // 宽度一变就按新宽度重测，滚动位置沿用浏览器保留的 scrollTop，不跳回顶部。
  const listReady = !loading && subtitle != null && cues.length > 0;
  const lastWidthRef = useRef(0);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const width = Math.round(entries[0].contentRect.width);
      if (width === lastWidthRef.current) {
        return;
      }
      lastWidthRef.current = width;
      virtualizer.measure();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [virtualizer, listReady]);

  useEffect(() => clearResumeTimer, []);

  function handleScroll() {
    // 列表一开始滚动就作废这一次按压，避免「按住滑动、松手落在某句上」被当成点击。
    tapRef.current = null;
    if (!autoFollow || cues.length === 0) {
      return;
    }
    if (performance.now() - lastProgrammaticRef.current < PROGRAMMATIC_GRACE_MS) {
      return;
    }
    pauseFollow();
  }

  // ---- 点句跳转（M-09）：不区分 tap / double-tap，连点以最后一次为准 ----

  function handleCuePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary) {
      return;
    }
    // 鼠标只认左键；触摸与手写笔不分按键。
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    tapRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
    };
  }

  function handleCuePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const tap = tapRef.current;
    if (!tap || tap.pointerId !== event.pointerId) {
      return;
    }
    if (
      Math.abs(event.clientX - tap.x) > TAP_SLOP_PX ||
      Math.abs(event.clientY - tap.y) > TAP_SLOP_PX
    ) {
      tap.moved = true;
    }
  }

  function handleCuePointerUp(
    event: ReactPointerEvent<HTMLDivElement>,
    cue: CueRow,
  ) {
    const tap = tapRef.current;
    tapRef.current = null;
    if (!tap || tap.pointerId !== event.pointerId || tap.moved) {
      return;
    }
    // 兜底再判一次：有的设备只发 pointercancel 之外的单次 move，阈值双保险。
    if (
      Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > TAP_SLOP_PX
    ) {
      return;
    }
    onSeekCue(cue);
  }

  function handleCuePointerCancel() {
    tapRef.current = null;
  }

  const encodingValue = subtitle?.encoding ?? "auto";

  return (
    <aside
      ref={rootRef}
      className={`subtitle-panel${drawer?.open ? " is-expanded" : ""}`}
    >
      {drawer && (
        <div
          className="drawer-grip"
          role="button"
          tabIndex={0}
          aria-label={drawer.open ? "收起字幕设置" : "展开字幕设置"}
          aria-expanded={drawer.open}
          onClick={drawer.onToggle}
          onKeyDown={(event) => {
            // 空格留给播放页的全局「播放 / 暂停」，这里只认 Enter。
            if (event.key === "Enter") {
              event.preventDefault();
              drawer.onToggle();
            }
          }}
        >
          <span className="drawer-grip-bar" aria-hidden="true" />
          <span className="drawer-grip-hint">
            {drawer.open ? "点此收起设置" : "点此展开设置"}
          </span>
        </div>
      )}

      <div className="panel-head">
        <span className="panel-title">字幕时间轴</span>
        <span className="panel-count">
          {subtitle ? `${cues.length} 句` : "未加载"}
        </span>
      </div>

      {subtitle && (
        <>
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

        <div className="panel-offset" role="group" aria-label="字幕整体偏移">
          <span className="panel-offset-label">偏移</span>
          <button
            type="button"
            className="panel-offset-step"
            title="字幕提前 0.1s"
            disabled={busy || offsetMs <= -10000}
            onClick={() => onOffsetChange(-100)}
          >
            −
          </button>
          <button
            type="button"
            className={`panel-offset-value${offsetMs !== 0 ? " is-set" : ""}`}
            title="点击重置为 0"
            disabled={busy}
            onClick={onOffsetReset}
          >
            {formatOffset(offsetMs)}
          </button>
          <button
            type="button"
            className="panel-offset-step"
            title="字幕延后 0.1s"
            disabled={busy || offsetMs >= 10000}
            onClick={() => onOffsetChange(100)}
          >
            ＋
          </button>
        </div>
        </>
      )}

      {hasBrokenChars && subtitle && (
        <div className="panel-note">
          当前编码下有异常字符，换一个编码试试（自动 / UTF-8 / GBK）
        </div>
      )}

      {loading && (
        <div className="state-block panel-state" role="status" aria-live="polite">
          <Captions size={22} />
          <div>
            正在读取字幕
            <span className="state-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
          <small>句数很多时（如 10 万句）需要几秒钟，完成后自动跳到当前句</small>
        </div>
      )}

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

      {!loading && subtitle && cues.length === 0 && (
        <div className="panel-empty">
          <Captions size={22} />
          <span>这份字幕里没有可用的句子</span>
          <small>换一个 srt / vtt 文件，或检查时间轴格式是否正确</small>
        </div>
      )}

      {!loading && subtitle && cues.length > 0 && (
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
                    onPointerDown={handleCuePointerDown}
                    onPointerMove={handleCuePointerMove}
                    onPointerUp={(event) => handleCuePointerUp(event, cue)}
                    onPointerCancel={handleCuePointerCancel}
                    onKeyDown={(event) => {
                      // 空格是全局播放 / 暂停，句子跳转只认 Enter。
                      if (event.key === "Enter") {
                        event.preventDefault();
                        onSeekCue(cue);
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
                    <button
                      type="button"
                      className={`cue-star${
                        collectedCues.has(cue.index) ? " is-on" : ""
                      }`}
                      aria-label={
                        collectedCues.has(cue.index)
                          ? "编辑这句的收藏标签"
                          : "收藏这句"
                      }
                      aria-pressed={collectedCues.has(cue.index)}
                      title={
                        collectedCues.has(cue.index)
                          ? "已收藏 · 点击编辑标签"
                          : "收藏这句"
                      }
                      // 星标不能触发「点句跳转」，按下、抬起、点击都要拦。
                      onPointerDown={(event) => event.stopPropagation()}
                      onPointerUp={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        onCollectCue(cue, event.currentTarget);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.stopPropagation();
                        }
                      }}
                    >
                      <Star
                        size={15}
                        fill={
                          collectedCues.has(cue.index)
                            ? "currentColor"
                            : "none"
                        }
                      />
                    </button>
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

      {subtitle && <div className="panel-foot">点击句子跳转到该句起点</div>}
    </aside>
  );
}