import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "../ui/Button";

export interface CollectBubbleProps {
  /** 气泡锚点：星标按钮本身。 */
  anchor: HTMLElement;
  mode: "create" | "edit";
  /** 句子预览，最多显示两行。 */
  cueText: string;
  /** 编辑态预填的标签。 */
  initialTags: string[];
  busy?: boolean;
  onClose: () => void;
  /** 提交（收藏或保存），参数为清洗后的标签数组。 */
  onSubmit: (tags: string[]) => void;
  /** 编辑态的「取消收藏」。 */
  onRemove: () => void;
}

const BUBBLE_WIDTH = 300;
const VIEWPORT_MARGIN = 8;
const NARROW_QUERY = 720;
const TAG_LIMIT = 5;
const TAG_MAX_CHARS = 24;

/** 中英文逗号、顿号都算分隔符。 */
const SPLIT = /[,，、]/;

function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of raw.split(SPLIT)) {
    const name = piece.trim().replace(/^#+/, "").trim();
    if (!name) {
      continue;
    }
    const key = name.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(name);
  }
  return out;
}

function validate(tags: string[]): string | null {
  if (tags.length > TAG_LIMIT) {
    return `最多 ${TAG_LIMIT} 个标签`;
  }
  for (const name of tags) {
    if ([...name].length > TAG_MAX_CHARS) {
      return `标签最多 ${TAG_MAX_CHARS} 个字`;
    }
    if (name.includes("/") || name.includes("\\")) {
      return "标签不能包含斜杠";
    }
  }
  return null;
}

/**
 * 收藏 / 编辑标签气泡。用 portal 挂到 body，避免被字幕列表的
 * `overflow: auto` 裁掉。窄屏改为底部浮层。
 */
export function CollectBubble({
  anchor,
  mode,
  cueText,
  initialTags,
  busy = false,
  onClose,
  onSubmit,
  onRemove,
}: CollectBubbleProps) {
  const bubbleRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initialTags.join(", "));
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [sheet, setSheet] = useState(false);

  const tags = useMemo(() => parseTags(value), [value]);

  // 只在打开时量一次：内容高度固定，反复测量会让 setState 自我触发。
  useLayoutEffect(() => {
    const element = bubbleRef.current;
    if (!element) {
      return;
    }
    const margin = VIEWPORT_MARGIN;
    if (window.innerWidth <= NARROW_QUERY) {
      setSheet(true);
      setPos(null);
      return;
    }
    setSheet(false);
    const rect = anchor.getBoundingClientRect();
    const width = element.offsetWidth || BUBBLE_WIDTH;
    const height = element.offsetHeight;
    let left = rect.right - width;
    left = Math.min(Math.max(margin, left), window.innerWidth - width - margin);
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - margin) {
      top = Math.max(margin, rect.top - height - 6);
    }
    setPos({ left, top });
  }, [anchor]);

  useEffect(() => {
    // preventScroll：聚焦输入框不能带动字幕列表滚动，否则会立刻触发「滚动关闭」。
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.setSelectionRange(value.length, value.length);
    // 只在打开时聚焦一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (bubbleRef.current?.contains(target)) {
        return;
      }
      // 点星标本身交给外层切换，不在关闭后立刻重开。
      if (anchor.contains(target)) {
        return;
      }
      onClose();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    // 滚动列表时气泡会跟句子脱节，直接关掉。
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, onClose]);

  function submit() {
    const problem = validate(tags);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    onSubmit(tags);
  }

  const isEdit = mode === "edit";

  return createPortal(
    <div
      ref={bubbleRef}
      className={`collect-bubble${sheet ? " is-sheet" : ""}`}
      style={
        sheet
          ? undefined
          : pos
            ? { left: pos.left, top: pos.top }
            : { visibility: "hidden" }
      }
      role="dialog"
      aria-label={isEdit ? "编辑收藏标签" : "收藏句子"}
    >
      <div className="collect-bubble-head">
        {isEdit ? "编辑标签" : "收藏句子"}
      </div>
      <p className="collect-bubble-text">“{cueText}”</p>
      <input
        ref={inputRef}
        className={`collect-bubble-input${error ? " is-error" : ""}`}
        value={value}
        placeholder="添加标签，逗号分隔，可留空"
        aria-label="标签"
        onChange={(event) => {
          setValue(event.currentTarget.value);
          if (error) {
            setError(null);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          }
          // 气泡内的空格是输入，不是全局播放 / 暂停。
          if (event.key === " ") {
            event.stopPropagation();
          }
        }}
      />
      <div className="collect-bubble-hint">
        {error ??
          `最多 ${TAG_LIMIT} 个，单个不超过 ${TAG_MAX_CHARS} 字${
            tags.length > 0 ? ` · 已填 ${tags.length} 个` : ""
          }`}
      </div>
      <div className="collect-bubble-actions">
        {isEdit && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onRemove}>
            取消收藏
          </Button>
        )}
        <span className="collect-bubble-spacer" />
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={submit}>
          {busy ? "保存中…" : isEdit ? "保存" : "收藏"}
        </Button>
      </div>
    </div>,
    document.body,
  );
}