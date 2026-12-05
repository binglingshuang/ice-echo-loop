import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { SPEED_MAX, SPEED_MIN, SPEED_PRESETS, formatSpeed } from "../lib/loop";

interface SpeedControlProps {
  speed: number;
  /** `silent` 为 true 时拖动滑杆不弹提示，避免连续提示刷屏。 */
  onChange: (next: number, silent?: boolean) => void;
}

/**
 * 播放速度弹层（D-30）：11 档预设 + 0.05 微调滑杆。
 * 音高保持由播放页的 `preservesPitch` 负责，这里只改数值。
 */
export function SpeedControl({ speed, onChange }: SpeedControlProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="ctl-pop" ref={rootRef}>
      <button
        type="button"
        className={`ctl-trigger${speed !== 1 ? " is-active" : ""}${
          open ? " is-open" : ""
        }`}
        title="播放速度（[ / ] 微调 0.05，保持音高）"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {formatSpeed(speed)}
      </button>

      {open && (
        <div className="speed-pop" role="dialog" aria-label="播放速度">
          <div className="pop-head">
            <span>播放速度</span>
            <span className="pop-value">{formatSpeed(speed)}</span>
          </div>

          <div className="pop-row">
            <button
              type="button"
              className="round-btn"
              title="减速 0.05"
              aria-label="减速"
              onClick={() => onChange(speed - 0.05)}
            >
              <Minus size={13} />
            </button>
            <input
              className="speed-range"
              type="range"
              min={SPEED_MIN}
              max={SPEED_MAX}
              step={0.05}
              value={speed}
              aria-label="播放速度滑杆"
              onChange={(event) => onChange(Number(event.target.value), true)}
            />
            <button
              type="button"
              className="round-btn"
              title="加速 0.05"
              aria-label="加速"
              onClick={() => onChange(speed + 0.05)}
            >
              <Plus size={13} />
            </button>
          </div>

          <div className="pop-chips">
            {SPEED_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={Math.abs(preset - speed) < 0.001 ? "is-on" : ""}
                onClick={() => onChange(preset)}
              >
                {formatSpeed(preset)}
              </button>
            ))}
          </div>

          <p className="pop-note">变速不变调，选择会记住并沿用到其它素材。</p>
        </div>
      )}
    </div>
  );
}