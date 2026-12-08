import { useEffect, useState } from "react";
import { History, Library, Settings, Star, Tag as TagIcon, X } from "lucide-react";
import {
  collectionApi,
  mediaApi,
  tagApi,
  type MediaCounts,
  type TagRow,
} from "../api";
import { navigate, type Route } from "../app/router";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { useImportStore } from "../ui/importStore";
import { toast } from "../ui/toast";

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
  const bump = useImportStore((state) => state.bump);
  const [counts, setCounts] = useState<MediaCounts | null>(null);
  const [tags, setTags] = useState<TagRow[]>([]);
  const [collected, setCollected] = useState(0);
  const [tagToDelete, setTagToDelete] = useState<TagRow | null>(null);
  const [deleting, setDeleting] = useState(false);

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

  useEffect(() => {
    let disposed = false;
    collectionApi
      .count()
      .then((next) => {
        if (!disposed) {
          setCollected(next);
        }
      })
      .catch(() => {
        // 错误提示已由 api 层统一处理。
      });
    return () => {
      disposed = true;
    };
  }, [version]);

  useEffect(() => {
    let disposed = false;
    tagApi
      .list()
      .then((next) => {
        if (!disposed) {
          setTags(
            [...next].sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN")),
          );
        }
      })
      .catch(() => {
        // 错误提示已由 api 层统一处理。
      });
    return () => {
      disposed = true;
    };
  }, [version]);

  function isTagActive(tag: TagRow): boolean {
    return (
      route.page === "library" &&
      route.view === "tag" &&
      route.tag.toLowerCase() === tag.name.toLowerCase()
    );
  }

  async function submitDeleteTag() {
    if (!tagToDelete || deleting) {
      return;
    }
    setDeleting(true);
    try {
      await tagApi.remove(tagToDelete.id);
      const removed = tagToDelete;
      setTagToDelete(null);
      bump();
      toast.success(`已删除标签「${removed.name}」`);
      if (isTagActive(removed)) {
        navigate({ page: "library", view: "all" });
      }
    } catch {
      // 错误提示已由 api 层统一处理。
    } finally {
      setDeleting(false);
    }
  }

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
        className={`nav-item${route.page === "collection" ? " on" : ""}`}
        onClick={() => navigate({ page: "collection" })}
      >
        <Star size={15} />
        <span>收藏夹</span>
        {collected > 0 && <span className="nav-count">{collected}</span>}
      </button>

      {tags.length > 0 && (
        <>
          <div className="nav-label">标签</div>
          {tags.map((tag) => (
            <div
              key={tag.id}
              className={`nav-item nav-item--tag${isTagActive(tag) ? " on" : ""}`}
            >
              <button
                type="button"
                className="nav-tag-main"
                title={`只看「${tag.name}」`}
                onClick={() =>
                  navigate({ page: "library", view: "tag", tag: tag.name })
                }
              >
                <TagIcon size={15} />
                <span className="nav-tag-name">{tag.name}</span>
                {tag.mediaCount > 0 && (
                  <span className="nav-count">{tag.mediaCount}</span>
                )}
              </button>
              <button
                type="button"
                className="nav-tag-del"
                title={`删除标签「${tag.name}」`}
                aria-label={`删除标签「${tag.name}」`}
                onClick={() => setTagToDelete(tag)}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </>
      )}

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

      <ConfirmDialog
        open={tagToDelete != null}
        title="删除标签"
        description={
          tagToDelete
            ? `会删除标签「${tagToDelete.name}」，并从 ${tagToDelete.mediaCount} 个素材上移除；素材本身和副本不受影响。`
            : undefined
        }
        confirmText={deleting ? "删除中…" : "删除标签"}
        tone="danger"
        onCancel={() => setTagToDelete(null)}
        onConfirm={() => void submitDeleteTag()}
      />
    </aside>
  );
}