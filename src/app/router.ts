import { useEffect, useState } from "react";

export type LibraryView = "all" | "recent";

export type Route =
  | { page: "library"; view: LibraryView }
  | { page: "settings" }
  | { page: "player"; id: string }
  | { page: "dev" };

function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, "");
  const [section, second] = raw.split("/");

  if (section === "settings") {
    return { page: "settings" };
  }

  if (section === "dev" && second === "components") {
    return { page: "dev" };
  }

  if (section === "player" && second) {
    return { page: "player", id: decodeURIComponent(second) };
  }

  if (section === "library") {
    // 旧版本可能留下 #/library/unmatched，直接回落到「全部素材」。
    if (second === "recent") {
      return { page: "library", view: second };
    }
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
    case "player":
      return `#/player/${encodeURIComponent(route.id)}`;
    case "library":
      return `#/library/${route.view}`;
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