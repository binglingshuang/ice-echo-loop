import type { ReactNode } from "react";

interface TooltipProps {
  content: string;
  placement?: "top" | "bottom";
  children: ReactNode;
}

export function Tooltip({ content, placement = "top", children }: TooltipProps) {
  return (
    <span className={`ui-tip ui-tip--${placement}`} data-tip={content}>
      {children}
    </span>
  );
}