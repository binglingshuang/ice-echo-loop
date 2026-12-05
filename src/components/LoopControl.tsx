import { useEffect, useRef } from "react";
import { ArrowLeftRight, Ban, Check, Repeat, Repeat1 } from "lucide-react";
import {
  LOOP_HINT,
  LOOP_LABEL,
  LOOP_MODES,
  type LoopMode,
} from "../lib/loop";

interface LoopControlProps {
  mode: LoopMode;
  /** 弹层的开合由播放页统一管理，键盘 L 与按钮共用一份状态。 */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (mode: LoopMode) => void;
  /** A、B 两点都未设好时，A-B 选项给出引导提示。 */
  abReady: boolean;
}

const MODE_ICON = {
  none: Ban,
  all: Repeat,
  sentence: Repeat1,
  ab: ArrowLeftRight,
} as const;

/**
 * 循环方式选择器：点开小弹层，一次点选一种模式，
 * 不再用同一枚按钮反复点击轮换。
 */
export function LoopControl({
  mode,
  open,
  onOpenChange,
  onSelect,
  abReady,
}: LoopControlProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const TriggerIcon = MODE_ICON[mode];

  useEffect(() => {
    if (!open) {
      return;
    }
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        onOpenChange(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onOpenChange(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onOpenChange]);

  return (
    <div className="loop-pop-root" ref={rootRef}>
      <button
        type="button"
        className={`loop-btn${mode !== "none" ? " is-on" : ""}${
          open ? " is-open" : ""
        }`}
        title={`循环方式：${LOOP_LABEL[mode]}（L 选择）`}
        aria-label={`循环方式：${LOOP_LABEL[mode]}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        <TriggerIcon size={15} />
        <span>{LOOP_LABEL[mode]}</span>
        <kbd>L</kbd>
      </button>

      {open && (
        <div className="loop-pop" role="menu" aria-label="选择循环方式">
          <div className="pop-head">
            <span>循环方式</span>
          </div>

          <div className="loop-pop-list">
            {LOOP_MODES.map((item) => {
              const Icon = MODE_ICON[item];
              const active = item === mode;
              const hint =
                item === "ab" && !abReady
                  ? "先按 A、B 设好区间，再选这项"
                  : LOOP_HINT[item];
              return (
                <button
                  key={item}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={`loop-option${active ? " is-on" : ""}`}
                  onClick={() => onSelect(item)}
                >
                  <Icon size={15} />
                  <span className="loop-option-text">
                    <span className="loop-option-label">{LOOP_LABEL[item]}</span>
                    <span className="loop-option-hint">{hint}</span>
                  </span>
                  <span className="loop-option-check" aria-hidden="true">
                    {active ? <Check size={14} /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}