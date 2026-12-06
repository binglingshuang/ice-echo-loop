import { useEffect, useState } from "react";

/**
 * 订阅一条 CSS 媒体查询。布局切换（桌面双栏 / 手机上下结构 / 横屏双栏）
 * 需要在 JS 里决定渲染哪一套控件，所以不能只靠 CSS。
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(query).matches,
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const sync = () => setMatches(mql.matches);
    sync();
    mql.addEventListener("change", sync);
    return () => mql.removeEventListener("change", sync);
  }, [query]);

  return matches;
}

/** 与 `app.css` 里的移动断点保持一致（<960 视为手机 / 窄窗口）。 */
export const COMPACT_QUERY = "(max-width: 959px)";