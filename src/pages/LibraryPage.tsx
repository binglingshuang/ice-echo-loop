import { FolderOpen } from "lucide-react";
import { navigate, type LibraryView } from "../app/router";

interface LibraryPageProps {
  view: LibraryView;
}

const COPY: Record<
  LibraryView,
  { title: string; sub: string; empty: string }
> = {
  all: {
    title: "素材库",
    sub: "共 0 个素材 · 全部为本地文件",
    empty: "还没有素材，导入后会显示在这里",
  },
  recent: {
    title: "最近播放",
    sub: "按最近播放时间排列",
    empty: "还没有播放记录",
  },
  unmatched: {
    title: "待配字幕",
    sub: "没有字幕的素材会集中在这里",
    empty: "所有素材都已配好字幕",
  },
};

export function LibraryPage({ view }: LibraryPageProps) {
  const copy = COPY[view];

  return (
    <div className="page">
      <div className="content-head">
        <div>
          <h1>{copy.title}</h1>
          <div className="sub">{copy.sub}</div>
        </div>
      </div>

      <div className="empty">
        <FolderOpen size={26} />
        <div>{copy.empty}</div>

        {import.meta.env.DEV && view === "all" && (
          <button
            type="button"
            className="dev-link"
            onClick={() => navigate({ page: "player", id: "demo" })}
          >
            开发自检：打开播放页
          </button>
        )}
      </div>
    </div>
  );
}