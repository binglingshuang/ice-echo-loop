export type CaptionSize = "small" | "medium" | "large";

export const CAPTION_SIZES: CaptionSize[] = ["small", "medium", "large"];

export const CAPTION_SIZE_LABEL: Record<CaptionSize, string> = {
  small: "小",
  medium: "中",
  large: "大",
};

export function parseCaptionSize(value: unknown): CaptionSize {
  return value === "small" || value === "large" ? value : "medium";
}

interface StageCaptionProps {
  /** 当前句文本；为空时不渲染任何东西。 */
  text: string;
  size: CaptionSize;
}

/**
 * 画面下方当前句字幕（D-27）：半透明底、最多 3 行、字号三档。
 * 文本直接用右侧字幕栏的当前句，两边不会出现「画面与列表不同步」。
 */
export function StageCaption({ text, size }: StageCaptionProps) {
  const content = text.trim();
  if (!content) {
    return null;
  }
  return (
    <div className={`stage-caption is-${size}`} aria-live="off">
      <p className="stage-caption-text">{content}</p>
    </div>
  );
}