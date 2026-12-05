import { Captions, History, Library, Settings } from "lucide-react";
import { navigate, type Route } from "../app/router";

interface SidebarProps {
  route: Route;
}

const isLibrary = (route: Route, view: string) =>
  route.page === "library" && route.view === view;

export function Sidebar({ route }: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="nav-label">库</div>

      <button
        type="button"
        className={`nav-item${isLibrary(route, "all") ? " on" : ""}`}
        onClick={() => navigate({ page: "library", view: "all" })}
      >
        <Library size={15} />
        <span>全部素材</span>
      </button>

      <button
        type="button"
        className={`nav-item${isLibrary(route, "recent") ? " on" : ""}`}
        onClick={() => navigate({ page: "library", view: "recent" })}
      >
        <History size={15} />
        <span>最近播放</span>
      </button>

      <button
        type="button"
        className={`nav-item${isLibrary(route, "unmatched") ? " on" : ""}`}
        onClick={() => navigate({ page: "library", view: "unmatched" })}
      >
        <Captions size={15} />
        <span>待配字幕</span>
      </button>

      <div className="nav-label">其他</div>

      <button
        type="button"
        className={`nav-item${route.page === "settings" ? " on" : ""}`}
        onClick={() => navigate({ page: "settings" })}
      >
        <Settings size={15} />
        <span>偏好设置</span>
      </button>

      <div className="side-foot">
        <div className="k">
          <span>本地占用</span>
          <b>—</b>
        </div>
        <div className="meter">
          <i style={{ width: "0%" }} />
        </div>
        <p>素材只保存在本机，手机与电脑互不同步。</p>
      </div>
    </aside>
  );
}