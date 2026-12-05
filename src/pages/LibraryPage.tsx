import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, FolderPlus, Music, Upload, Video } from "lucide-react";
import { mediaApi, type MediaRow } from "../api";
import { navigate, type LibraryView } from "../app/router";
import { probeMediaMeta, resolveMediaSrc } from "../lib/mediaMeta";
import { Button } from "../ui/Button";
import { Tag } from "../ui/Tag";
import { toast } from "../ui/toast";
import { useImportStore } from "../ui/importStore";

interface LibraryPageProps {
  view: LibraryView;
}

const COPY: Record<LibraryView, { title: string; sub: string; empty: string }> = {
  all: {
    title: "素材库",
    sub: "全部为本地文件",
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

const MEDIA_EXTENSIONS = [
  "mp4",
  "mkv",
  "webm",
  "mp3",
  "m4a",
  "aac",
  "wav",
  "flac",
  "ogg",
  "srt",
  "vtt",
  "txt",
];

function formatDuration(ms: number | null): string {
  if (ms == null) {
    return "--";
  }
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function filterByView(items: MediaRow[], view: LibraryView): MediaRow[] {
  if (view === "recent") {
    return items.filter((item) => item.lastPlayedAt != null);
  }
  if (view === "unmatched") {
    return items.filter((item) => item.subtitleId == null);
  }
  return items;
}

export function LibraryPage({ view }: LibraryPageProps) {
  const copy = COPY[view];
  const version = useImportStore((state) => state.version);
  const importRunning = useImportStore((state) => state.status === "running");
  const startImport = useImportStore((state) => state.start);
  const [items, setItems] = useState<MediaRow[]>([]);
  const [loading, setLoading] = useState(true);
  const itemsRef = useRef<MediaRow[]>([]);
  itemsRef.current = items;
  const probingRef = useRef<Set<string>>(new Set());

  // 导入或启动后，为尚未读取元信息的素材补时长与分辨率。
  useEffect(() => {
    if (loading) {
      return;
    }
    const pending = itemsRef.current.filter(
      (item) =>
        item.durationMs == null &&
        !item.metaFailed &&
        !probingRef.current.has(item.id),
    );
    if (pending.length === 0) {
      return;
    }

    let disposed = false;
    void (async () => {
      for (const row of pending) {
        if (disposed) {
          return;
        }
        probingRef.current.add(row.id);
        try {
          const src = await resolveMediaSrc(row.path);
          const meta = await probeMediaMeta(src, row.type === "video");
          await mediaApi.setMeta(row.id, {
            durationMs: meta.durationMs,
            width: meta.width,
            height: meta.height,
            metaFailed: meta.failed,
          });
          if (disposed) {
            return;
          }
          setItems((prev) =>
            prev.map((item) =>
              item.id === row.id
                ? {
                    ...item,
                    durationMs: meta.durationMs,
                    width: meta.width,
                    height: meta.height,
                    metaFailed: meta.failed,
                  }
                : item,
            ),
          );
        } catch {
          probingRef.current.delete(row.id);
        }
      }
    })();

    return () => {
      disposed = true;
    };
  }, [loading, version]);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    mediaApi
      .list()
      .then((rows) => {
        if (!disposed) {
          setItems(rows);
        }
      })
      .catch(() => {
        // 错误提示已由 api 层 toast 展示。
      })
      .finally(() => {
        if (!disposed) {
          setLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, [version]);

  const visible = filterByView(items, view);

  async function pickFiles() {
    try {
      const picked = await open({
        multiple: true,
        title: "选择音视频文件",
        filters: [
          { name: "音视频与字幕", extensions: MEDIA_EXTENSIONS },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (!picked) {
        return;
      }
      const paths = Array.isArray(picked) ? picked : [picked];
      await startImport(paths);
    } catch {
      toast.error("无法打开文件选择器");
    }
  }

  async function pickFolder() {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择素材文件夹",
      });
      if (typeof picked !== "string") {
        return;
      }
      await startImport([picked]);
    } catch {
      toast.error("无法打开文件夹选择器");
    }
  }

  return (
    <div className="page">
      <div className="content-head">
        <div>
          <h1>{copy.title}</h1>
          <div className="sub">
            {items.length} 个素材 · {copy.sub}
          </div>
        </div>

        <div className="head-actions">
          <Button
            variant="secondary"
            icon={<Upload size={14} />}
            disabled={importRunning}
            onClick={() => void pickFiles()}
          >
            导入文件
          </Button>
          <Button
            variant="primary"
            icon={<FolderPlus size={14} />}
            disabled={importRunning}
            onClick={() => void pickFolder()}
          >
            导入文件夹
          </Button>
        </div>
      </div>

      {loading && <div className="empty">正在读取素材库…</div>}

      {!loading && visible.length === 0 && (
        <div className="empty">
          <FolderOpen size={26} />
          <div>{copy.empty}</div>

          {import.meta.env.DEV && view === "all" && (
            <>
              <button
                type="button"
                className="dev-link"
                onClick={() => navigate({ page: "player", id: "demo" })}
              >
                开发自检：打开播放页
              </button>
              <button
                type="button"
                className="dev-link"
                onClick={() => navigate({ page: "dev" })}
              >
                开发自检：组件预览
              </button>
            </>
          )}
        </div>
      )}

      {!loading && visible.length > 0 && (
        <div className="media-list">
          {visible.map((item) => (
            <div
              key={item.id}
              className="media-row"
              role="button"
              tabIndex={0}
              onClick={() => navigate({ page: "player", id: item.id })}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  navigate({ page: "player", id: item.id });
                }
              }}
            >
              <div className={`media-icon ${item.type}`}>
                {item.type === "video" ? <Video size={15} /> : <Music size={15} />}
              </div>

              <div className="media-main">
                <div className="media-title" title={item.fileName}>
                  {item.title}
                </div>
                <div
                  className="media-file"
                  title={
                    item.width && item.height
                      ? `${item.width}×${item.height}`
                      : undefined
                  }
                >
                  {item.fileName}
                  {item.width && item.height
                    ? ` · ${item.width}×${item.height}`
                    : ""}
                </div>
              </div>

              <Tag variant={item.subtitleId ? "ok" : "neutral"}>
                {item.subtitleId
                  ? item.subtitleLineCount
                    ? `已配对 · ${item.subtitleLineCount} 句`
                    : "已配对"
                  : "无字幕"}
              </Tag>

              {item.metaFailed && <Tag variant="warn">元信息读取失败</Tag>}

              <span className="media-duration">
                {formatDuration(item.durationMs)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}