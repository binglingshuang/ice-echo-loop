import { useEffect, useState } from "react";
import { Captions, History, Library, Settings } from "lucide-react";
import { mediaApi, type MediaCounts } from "../api";
import { navigate, type Route } from "../app/router";
import { useImportStore } from "../ui/importStore";

interface SidebarProps {
  route: Route;
}

const isLibrary = (route: Route, view: string) =>
  route.page === "library" && route.view === view;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 MB";
  }
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) {
    return `${gb.toFixed(1)} GB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

export function Sidebar({ route }: SidebarProps) {
  const version = useImportStore((state) => state.version);
  const [counts, setCounts] = useState<MediaCounts | null>(null);

  useEffect(() => {
    let disposed = false;
    mediaApi
      .counts()
      .then((next) => {
        if (!disposed) {
          setCounts(next);
        }
      })
      .catch(() => {
        // 错误提示已由 api 层统一处理。
      });
    return () => {
      disposed = true;
    };
  }, [version]);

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
        {counts && counts.total > 0 && (
          <span className="nav-count">{counts.total}</span>
        )}
      </button>

      <button
        type="button"
        className={`nav-item${isLibrary(route, "recent") ? " on" : ""}`}
        onClick={() => navigate({ page: "library", view: "recent" })}
      >
        <History size={15} />
        <span>最近播放</span>
        {counts && counts.recent > 0 && (
          <span className="nav-count">{counts.recent}</span>
        )}
      </button>

      <button
        type="button"
        className={`nav-item${isLibrary(route, "unmatched") ? " on" : ""}`}
        onClick={() => navigate({ page: "library", view: "unmatched" })}
      >
        <Captions size={15} />
        <span>待配字幕</span>
        {counts && counts.unmatched > 0 && (
          <span className="nav-count hot">{counts.unmatched}</span>
        )}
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
          <b>{counts ? formatBytes(counts.bytes) : "—"}</b>
        </div>
        <div className="meter">
          <i style={{ width: "0%" }} />
        </div>
        <p>素材只保存在本机，手机与电脑互不同步。</p>
      </div>
    </aside>
  );
}