import type { ReactNode } from "react";

export type TagVariant = "neutral" | "ok" | "warn" | "err" | "accent";

interface TagProps {
  variant?: TagVariant;
  children: ReactNode;
}

export function Tag({ variant = "neutral", children }: TagProps) {
  return <span className={`ui-tag ui-tag--${variant}`}>{children}</span>;
}