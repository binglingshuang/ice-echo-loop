import { useEffect, useState } from "react";

export type LibraryView = "all" | "recent" | "tag";

export type Route =
  | { page: "library"; view: "all" | "recent" }
  | { page: "library"; view: "tag"; tag: string }
  | { page: "settings" }
  /** `cue` 为可选句序号：从收藏夹跳过来时定位到该句。 */
  | { page: "player"; id: string; cue?: number }
  | { page: "collection" }
  | { page: "dev" };

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** 路径里只接受纯数字的句序号，其余一律当作没有。 */
function parseCue(raw: string | undefined): number | undefined {
  if (!raw || !/^\d+$/.test(raw)) {
    return undefined;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, "");
  const segments = raw.split("/");
  const [section, second] = segments;

  if (section === "settings") {
    return { page: "settings" };
  }

  if (section === "dev" && second === "components") {
    return { page: "dev" };
  }

  if (section === "collection") {
    return { page: "collection" };
  }

  if (section === "player" && second) {
    return {
      page: "player",
      id: decodeURIComponent(second),
      cue: parseCue(segments[2]),
    };
  }

  if (section === "library") {
    if (second === "recent") {
      return { page: "library", view: "recent" };
    }
    if (second === "tag") {
      // 标签名里允许出现空格、中文，#/ 由 encodeURIComponent 编码；
      // 仍按段拼接一次，兼容历史链接里未编码的字符。
      const name = decodeSegment(segments.slice(2).join("/")).trim();
      if (name) {
        return { page: "library", view: "tag", tag: name };
      }
    }
    // 旧版本可能留下 #/library/unmatched，直接回落到「全部素材」。
    return { page: "library", view: "all" };
  }

  return { page: "library", view: "all" };
}

export function routeToHash(route: Route): string {
  switch (route.page) {
    case "settings":
      return "#/settings";
    case "dev":
      return "#/dev/components";
    case "collection":
      return "#/collection";
    case "player":
      return route.cue != null
        ? `#/player/${encodeURIComponent(route.id)}/${route.cue}`
        : `#/player/${encodeURIComponent(route.id)}`;
    case "library":
      return route.view === "tag"
        ? `#/library/tag/${encodeURIComponent(route.tag)}`
        : `#/library/${route.view}`;
  }
}

/** 用 URL hash 保存路由：刷新（Ctrl+R）后仍停在原页面。 */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));

  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);

    if (!window.location.hash) {
      window.history.replaceState(null, "", "#/library/all");
    }

    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  return route;
}

export function navigate(route: Route): void {
  window.location.hash = routeToHash(route);
}