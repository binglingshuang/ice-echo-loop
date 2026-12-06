import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowDownWideNarrow,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Play,
  RotateCcw,
  Search,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { mediaApi, subtitleApi, type MediaRow } from "../api";
import { navigate, type LibraryView } from "../app/router";
import { probeMediaMeta } from "../lib/mediaMeta";
import { probePlayability } from "../lib/playability";
import { resolveMediaSrc } from "../lib/mediaSrc";
import { isAndroid } from "../lib/platform";
import { cleanupSafStaging, pickSinglePath } from "../api/saf";
import { TagEditorDialog } from "../components/TagEditorDialog";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Tag } from "../ui/Tag";
import { toast } from "../ui/toast";
import { useImportStore } from "../ui/importStore";
import { getPref, setPref } from "../ui/prefsStore";

interface LibraryPageProps {
  view: LibraryView;
  /** `view === "tag"` 时要筛选的标签名。 */
  tag?: string;
}

const COPY: Record<"all" | "recent", { title: string; sub: string; empty: string }> = {
  all: {
    title: "素材库",
    sub: "全部为本地文件",
    empty: "还没有素材，点右上角「导入文件」或「导入文件夹」",
  },
  recent: {
    title: "最近播放",
    sub: "按最近播放时间排列",
    empty: "还没有播放记录",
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

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatDuration(ms: number | null): string {
  if (ms == null) {
    return "--";
  }
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(rest)}`;
  }
  return `${pad(minutes)}:${pad(rest)}`;
}

function formatLastPlayed(ts: number | null): string {
  if (ts == null) {
    return "未播放";
  }
  const date = new Date(ts);
  const now = new Date();
  const dayStart = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;

  if (days <= 0) {
    return `今天 ${time}`;
  }
  if (days === 1) {
    return `昨天 ${time}`;
  }
  if (days < 7) {
    return `${days} 天前`;
  }
  if (days < 14) {
    return "上周";
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

type FilterKey = "all" | "video" | "audio";
type SortKey = "recent" | "added" | "name" | "duration";

/** 兼容旧版本存下的 "nosub" / "video+nosub" 等取值，一律回落到"全部"。 */
function parseFilter(value: string | undefined): FilterKey {
  if (value === "video" || value === "audio") {
    return value;
  }
  return "all";
}

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "video", label: "视频" },
  { key: "audio", label: "音频" },
];

const SORTS: { key: SortKey; label: string }[] = [
  { key: "recent", label: "最近播放" },
  { key: "added", label: "导入时间" },
  { key: "name", label: "名称" },
  { key: "duration", label: "时长" },
];

function formatSize(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) {
    return `${gb.toFixed(1)} GB`;
  }
  const mb = bytes / 1024 ** 2;
  if (mb >= 1) {
    return `${mb.toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function filterByView(
  items: MediaRow[],
  view: "all" | "recent",
): MediaRow[] {
  if (view === "recent") {
    return items.filter((item) => item.lastPlayedAt != null);
  }
  return items;
}

/**
 * 列表滚动位置按视图记住：进播放页再返回时仍停在原位置。
 * 放在模块级，页面卸载重建后也能取回。
 */
const scrollMemory: Record<string, number> = {};

export function LibraryPage({ view, tag }: LibraryPageProps) {
  const copy =
    view === "tag"
      ? {
          title: tag ? `#${tag}` : "标签",
          sub: "按标签筛选",
          empty: "这个标签下还没有素材",
        }
      : COPY[view];
  const version = useImportStore((state) => state.version);
  const importRunning = useImportStore((state) => state.status === "running");
  const startImport = useImportStore((state) => state.start);
  const startAndroidImport = useImportStore((state) => state.startAndroid);
  const bump = useImportStore((state) => state.bump);
  const [items, setItems] = useState<MediaRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKey>(() =>
    parseFilter(getPref("library.filter")),
  );
  const [sort, setSort] = useState<SortKey>(() => {
    const saved = getPref("library.sort");
    return SORTS.some((item) => item.key === saved)
      ? (saved as SortKey)
      : "recent";
  });
  /**
   * 行操作菜单的锚点：按钮位置决定展开方向。
   * anchorTop / anchorBottom 是触发按钮的上下边，用于空间不够时向上翻转。
   */
  const [menu, setMenu] = useState<{
    id: string;
    x: number;
    anchorTop: number;
    anchorBottom: number;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  /** 菜单实际渲染位置（测量高度后再定位，避免贴近底部时被窗口裁掉）。 */
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(
    null,
  );
  const [renameTarget, setRenameTarget] = useState<MediaRow | null>(null);
  const [tagTarget, setTagTarget] = useState<MediaRow | null>(null);
  /** 滚动位置按视图记住；不同标签各记一份。 */
  const scrollKey = view === "tag" ? `tag:${tag ?? ""}` : view;
  const [renameValue, setRenameValue] = useState("");
  const [confirmTarget, setConfirmTarget] = useState<{
    item: MediaRow;
    mode: "remove" | "trash";
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reimporting, setReimporting] = useState<string | null>(null);
  const [subtitlePicking, setSubtitlePicking] = useState<string | null>(null);
  const itemsRef = useRef<MediaRow[]>([]);
  itemsRef.current = items;
  const probingRef = useRef<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setLoadError(false);
    mediaApi
      .list()
      .then((rows) => {
        if (!disposed) {
          setItems(rows);
        }
      })
      .catch(() => {
        // 具体原因已由 api 层 toast 展示；这里留住页面状态，避免错当「空库」。
        if (!disposed) {
          setLoadError(true);
        }
      })
      .finally(() => {
        if (!disposed) {
          setLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, [version, reloadTick]);

  // 列表重载（导入、重新导入、重命名等）后允许对之前失败过的条目重试元信息。
  useEffect(() => {
    if (!loading) {
      probingRef.current.clear();
    }
  }, [version, loading]);

  // 导入或启动后，为尚未读取元信息的素材补时长与分辨率。
  useEffect(() => {
    if (loading) {
      return;
    }
    const pending = itemsRef.current.filter(
      (item) =>
        item.durationMs == null &&
        !item.metaFailed &&
        // 副本缺失时探测必然失败，等重新导入后再补。
        !item.missing &&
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

  // 导入后（或旧库升级后）对未探测过的素材做一次格式预判：列表先用黄色标签
  // 提示「可能无法播放」，真正不支持时再由播放页的 error 事件改写为「无法播放」。
  useEffect(() => {
    if (loading) {
      return;
    }
    const pending = itemsRef.current.filter(
      (item) => item.playStatus == null && !item.missing,
    );
    if (pending.length === 0) {
      return;
    }

    let disposed = false;
    void (async () => {
      for (const row of pending) {
        const status = probePlayability(row.fileName);
        try {
          await mediaApi.setPlayStatus(row.id, status);
        } catch {
          // 写库失败不影响本次显示，下次刷新会重试。
        }
        if (disposed) {
          return;
        }
        setItems((prev) =>
          prev.map((item) =>
            item.id === row.id ? { ...item, playStatus: status } : item,
          ),
        );
      }
    })();

    return () => {
      disposed = true;
    };
  }, [loading, version]);

  // 从播放页返回时恢复上次滚动位置（虚拟列表按总高度估算，等一帧再设）。
  useEffect(() => {
    if (loading) {
      return;
    }
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    const target = scrollMemory[scrollKey] ?? 0;
    const frame = requestAnimationFrame(() => {
      element.scrollTop = target;
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, scrollKey]);

  const inView =
    view === "tag"
      ? items.filter(
          (item) =>
            tag != null &&
            item.tags.some(
              (name) => name.toLowerCase() === tag.toLowerCase(),
            ),
        )
      : filterByView(items, view);
  const keyword = query.trim().toLowerCase();
  const searched = keyword
    ? inView.filter(
        (item) =>
          item.title.toLowerCase().includes(keyword) ||
          item.fileName.toLowerCase().includes(keyword),
      )
    : inView;

  const chipped = searched.filter((item) => {
    if (filter !== "all" && item.type !== filter) {
      return false;
    }
    return true;
  });

  const visible = chipped.slice().sort((a, b) => {
    if (sort === "name") {
      return a.title.localeCompare(b.title, "zh-Hans-CN");
    }
    if (sort === "duration") {
      return (b.durationMs ?? -1) - (a.durationMs ?? -1);
    }
    if (sort === "added") {
      return b.addedAt - a.addedAt;
    }
    return (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0);
  });

  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 68,
    overscan: 10,
  });

  function changeFilter(next: FilterKey) {
    setFilter(next);
    setPref("library.filter", next);
  }

  function isChipActive(key: FilterKey): boolean {
    return filter === key;
  }

  function toggleChip(key: FilterKey) {
    changeFilter(key);
  }

  function changeSort(next: SortKey) {
    setSort(next);
    setPref("library.sort", next);
  }

  function cycleSort() {
    const index = SORTS.findIndex((item) => item.key === sort);
    changeSort(SORTS[(index + 1) % SORTS.length].key);
  }

  // 菜单挂载后按真实高度定位：下方空间不足就翻到触发按钮上方，同时把横向位置收进视口。
  useLayoutEffect(() => {
    if (!menu) {
      setMenuPos(null);
      return;
    }
    const el = menuRef.current;
    if (!el) {
      return;
    }
    const gap = 4;
    const margin = 8;
    const height = el.offsetHeight;
    const width = el.offsetWidth;
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;

    const spaceBelow = viewportH - menu.anchorBottom - gap - margin;
    const spaceAbove = menu.anchorTop - gap - margin;
    // 下方放不下、且上方确实更宽敞时才向上弹出，否则保留向下并贴底收边。
    const flipUp = height > spaceBelow && spaceAbove > spaceBelow;

    let top = flipUp
      ? menu.anchorTop - gap - height
      : menu.anchorBottom + gap;
    top = Math.max(margin, Math.min(top, viewportH - height - margin));

    const left = Math.max(
      margin,
      Math.min(menu.x, viewportW - width - margin),
    );

    setMenuPos((prev) =>
      prev && prev.left === left && prev.top === top ? prev : { left, top },
    );
  }, [menu]);

  useEffect(() => {
    if (!menu) {
      return;
    }
    const close = () => setMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(null);
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
    };
  }, [menu]);

  function openRename(item: MediaRow) {
    setRenameValue(item.title);
    setRenameTarget(item);
    setMenu(null);
  }

  async function submitRename() {
    if (!renameTarget || busy) {
      return;
    }
    const title = renameValue.trim();
    if (!title) {
      toast.error("标题不能为空");
      return;
    }
    setBusy(true);
    try {
      await mediaApi.rename(renameTarget.id, title);
      setRenameTarget(null);
      bump();
      toast.success("已重命名");
    } catch {
      // 错误提示已由 api 层统一处理。
    } finally {
      setBusy(false);
    }
  }

  async function submitConfirm() {
    if (!confirmTarget || busy) {
      return;
    }
    setBusy(true);
    try {
      if (confirmTarget.mode === "remove") {
        await mediaApi.remove(confirmTarget.item.id);
      } else {
        await mediaApi.trash(confirmTarget.item.id);
      }
      setConfirmTarget(null);
      bump();
      toast.success(
        confirmTarget.mode === "remove" ? "已从库中移除" : "已移入系统回收站",
      );
    } catch {
      // 错误提示已由 api 层统一处理。
    } finally {
      setBusy(false);
    }
  }

  /** 进播放页前先校验副本：缺失则标红并留在列表。 */
  async function openPlayer(item: MediaRow) {
    if (item.missing) {
      toast.error("素材副本已缺失，请点「重新导入」恢复");
      return;
    }
    try {
      const intact = await mediaApi.check(item.id);
      if (!intact) {
        setItems((prev) =>
          prev.map((row) => (row.id === item.id ? { ...row, missing: true } : row)),
        );
        toast.error("素材副本已缺失，请点「重新导入」恢复");
        return;
      }
    } catch {
      return;
    }
    navigate({ page: "player", id: item.id });
  }

  /** 重新导入：按原文件名与大小匹配，恢复 media/ 内的副本。 */
  async function pickReimport(item: MediaRow) {
    setMenu(null);
    if (reimporting) {
      return;
    }
    try {
      const extension = item.fileName.split(".").pop() ?? "*";
      const picked = isAndroid()
        ? await pickSinglePath()
        : await open({
            multiple: false,
            title: `重新导入《${item.title}》`,
            filters: [
              { name: "原始文件", extensions: [extension] },
              { name: "所有文件", extensions: ["*"] },
            ],
          });
      if (typeof picked !== "string") {
        return;
      }
      setReimporting(item.id);
      await mediaApi.reimport(item.id, picked);
      bump();
      toast.success("副本已恢复");
    } catch {
      // 「与记录不匹配」等提示已由 api 层统一弹出。
    } finally {
      if (isAndroid()) {
        cleanupSafStaging();
      }
      setReimporting(null);
    }
  }

  /** 给某个素材挑一个字幕文件；失败提示由 api 层统一弹出。 */
  async function pickSubtitle(item: MediaRow) {
    setMenu(null);
    if (subtitlePicking === item.id) {
      return;
    }
    try {
      const picked = isAndroid()
        ? await pickSinglePath()
        : await open({
            multiple: false,
            title: `为《${item.title}》选择字幕`,
            filters: [
              { name: "字幕文件", extensions: ["srt", "vtt", "txt"] },
              { name: "所有文件", extensions: ["*"] },
            ],
          });
      if (typeof picked !== "string") {
        return;
      }
      setSubtitlePicking(item.id);
      const result = await subtitleApi.importFile(item.id, picked);
      bump();
      toast.success(`已加载字幕，共 ${result.count} 句`);
      if (result.suspect) {
        toast.info("字幕里可能有异常字符，可在播放页切换编码");
      }
    } catch {
      // 错误提示已由 api 层统一弹出。
    } finally {
      if (isAndroid()) {
        cleanupSafStaging();
      }
      setSubtitlePicking(null);
    }
  }

  async function pickFiles() {
    if (isAndroid()) {
      await startAndroidImport("files");
      return;
    }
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
    if (isAndroid()) {
      await startAndroidImport("folder");
      return;
    }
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

  const countText =
    visible.length === items.length
      ? `共 ${items.length} 个素材`
      : `共 ${items.length} 个素材 · 显示 ${visible.length} 个`;

  const isEmptyLibrary = items.length === 0;

  return (
    <div className="page page--table">
      <div className="content-head">
        <div>
          <h1>{copy.title}</h1>
          <div className="sub">
            {countText} · {copy.sub}
          </div>
        </div>

        <div className="head-actions">
          <div className="search">
            <Search size={14} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标题或文件名…"
              aria-label="搜索标题或文件名"
            />
          </div>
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

      <div className="toolbar">
        <div className="chips" role="group" aria-label="素材筛选">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={isChipActive(item.key) ? "on" : ""}
              aria-pressed={isChipActive(item.key)}
              onClick={() => toggleChip(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="spacer" />

        <button
          type="button"
          className="sort"
          onClick={cycleSort}
          title="切换排序方式"
        >
          <ArrowDownWideNarrow size={13} />
          <span>排序：</span>
          <b>{SORTS.find((item) => item.key === sort)?.label}</b>
        </button>
      </div>

      {!loading && !loadError && visible.length > 0 && (
        <div className="table-head">
          <span>素材</span>
          <span>时长</span>
          <span>最近播放</span>
          <span className="col-actions">操作</span>
        </div>
      )}

      {loading && (
        <div className="state-block" role="status" aria-live="polite">
          <FolderOpen size={24} />
          <div>
            正在读取素材库
            <span className="state-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
          <small>素材较多时首次读取会多花一点时间</small>
        </div>
      )}

      {!loading && loadError && (
        <div className="state-block is-error" role="alert">
          <TriangleAlert size={24} />
          <div>素材库读取失败</div>
          <small>
            数据库可能被其他程序占用，或数据目录暂时不可访问；重试一次，仍失败可到设置页确认数据目录是否存在。
          </small>
          <div className="state-action">
            <Button
              variant="secondary"
              icon={<RotateCcw size={14} />}
              onClick={() => setReloadTick((value) => value + 1)}
            >
              重新读取
            </Button>
          </div>
        </div>
      )}

      {!loading && !loadError && visible.length === 0 && (
        <div className="state-block">
          <FolderOpen size={26} />
          <div>{isEmptyLibrary ? copy.empty : "没有匹配的素材"}</div>
          {!isEmptyLibrary && (
            <small>换一个关键词，或把筛选切回「全部」</small>
          )}

          {import.meta.env.DEV && view === "all" && isEmptyLibrary && (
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

      {!loading && !loadError && visible.length > 0 && (
        <div
          className="table-wrap"
          ref={scrollRef}
          onScroll={(event) => {
            scrollMemory[scrollKey] = event.currentTarget.scrollTop;
          }}
        >
          <div
            className="table-body"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const item = visible[virtualRow.index];
              return (
                <div
                  key={item.id}
                  className={`table-row${item.missing ? " missing" : ""}`}
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                  role="button"
                  tabIndex={0}
                  onClick={() => void openPlayer(item)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      void openPlayer(item);
                    }
                  }}
                >
                  <div className="cell-title">
                    <div className={`thumb ${item.type}`}>
                      {item.type === "video" ? (
                        <Play size={14} />
                      ) : (
                        <span className="thumb-note">♪</span>
                      )}
                    </div>
                    <div className="cell-main">
                      <div className="cell-name" title={item.title}>
                        {item.title}
                      </div>
                      <div
                        className="cell-file"
                        title={
                          item.width && item.height
                            ? `${item.fileName} · ${item.width}×${item.height}`
                            : item.fileName
                        }
                      >
                        {item.fileName}
                        {item.width && item.height
                          ? ` · ${item.width}×${item.height}`
                          : ""}
                      </div>
                      <div className="cell-tags">
                        {item.tags.slice(0, 2).map((name) => (
                          <Tag key={name} variant="accent">
                            {name}
                          </Tag>
                        ))}
                        {item.tags.length > 2 && (
                          <Tag variant="accent">+{item.tags.length - 2}</Tag>
                        )}
                        {item.missing && <Tag variant="err">文件缺失</Tag>}
                        {item.subtitleId ? (
                          <Tag variant="ok">
                            {item.subtitleLineCount
                              ? `${item.subtitleLineCount} 句字幕`
                              : "已配字幕"}
                          </Tag>
                        ) : (
                          <Tag variant="warn">无字幕</Tag>
                        )}
                        {item.metaFailed &&
                          item.playStatus !== "maybe" &&
                          item.playStatus !== "no" && (
                            <Tag variant="warn">元信息读取失败</Tag>
                          )}
                        {item.playStatus === "maybe" && (
                          <Tag variant="warn">可能无法播放</Tag>
                        )}
                        {item.playStatus === "no" && (
                          <Tag variant="err">当前系统无法播放</Tag>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="cell num">{formatDuration(item.durationMs)}</div>

                  <div className="cell dim">
                    {formatLastPlayed(item.lastPlayedAt)}
                  </div>

                  <div className="actions">
                    {item.missing && (
                      <button
                        type="button"
                        title="重新导入原始文件"
                        disabled={reimporting === item.id}
                        onClick={(event) => {
                          event.stopPropagation();
                          void pickReimport(item);
                        }}
                      >
                        <RotateCcw size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      title="更多操作"
                      onClick={(event) => {
                        event.stopPropagation();
                        const rect = event.currentTarget.getBoundingClientRect();
                        setMenuPos(null);
                        setMenu({
                          id: item.id,
                          x: rect.right - 140,
                          anchorTop: rect.top,
                          anchorBottom: rect.bottom,
                        });
                      }}
                    >
                      <MoreHorizontal size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {menu &&
        (() => {
          const item = items.find((entry) => entry.id === menu.id);
          if (!item) {
            return null;
          }
          const menuStyle = menuPos
            ? { left: menuPos.left, top: menuPos.top }
            : {
                left: menu.x,
                top: menu.anchorBottom + 4,
                visibility: "hidden" as const,
              };
          return (
            <div
              ref={menuRef}
              className="row-menu"
              style={menuStyle}
              onMouseDown={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                disabled={subtitlePicking === item.id || item.missing}
                onClick={() => void pickSubtitle(item)}
              >
                {item.subtitleId ? "替换字幕…" : "加载字幕…"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTagTarget(item);
                  setMenu(null);
                }}
              >
                {item.tags.length > 0 ? "编辑标签…" : "添加标签…"}
              </button>
              <button type="button" onClick={() => openRename(item)}>
                重命名
              </button>
              {item.missing && (
                <button type="button" onClick={() => void pickReimport(item)}>
                  重新导入…
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setConfirmTarget({ item, mode: "remove" });
                  setMenu(null);
                }}
              >
                从库中移除
              </button>
              {!isAndroid() && (
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    setConfirmTarget({ item, mode: "trash" });
                    setMenu(null);
                  }}
                >
                  删除文件
                </button>
              )}
            </div>
          );
        })()}

      <ConfirmDialog
        open={confirmTarget != null}
        title={confirmTarget?.mode === "trash" ? "删除文件" : "从库中移除"}
        description={
          confirmTarget
            ? confirmTarget.mode === "trash"
              ? `会把《${confirmTarget.item.title}》的副本移入系统回收站，并从库中移除记录。不会影响你原来的下载文件。`
              : `将从库中移除《${confirmTarget.item.title}》，删除应用内的副本与字幕绑定，释放约 ${formatSize(confirmTarget.item.size)}。不会影响你原来的下载文件。`
            : undefined
        }
        confirmText={confirmTarget?.mode === "trash" ? "移入回收站" : "确认移除"}
        tone="danger"
        onConfirm={() => void submitConfirm()}
        onCancel={() => setConfirmTarget(null)}
      />

      {renameTarget && (
        <div
          className="ui-dialog-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setRenameTarget(null);
            }
          }}
        >
          <div className="ui-dialog" role="dialog" aria-modal="true">
            <h2 className="ui-dialog-title">重命名</h2>
            <p className="ui-dialog-desc">
              只修改库内标题，原文件名保持不变。
            </p>
            <input
              className="ui-input"
              value={renameValue}
              maxLength={120}
              autoFocus
              onChange={(event) => setRenameValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void submitRename();
                }
                if (event.key === "Escape") {
                  setRenameTarget(null);
                }
              }}
            />
            <div className="ui-dialog-actions">
              <Button variant="ghost" onClick={() => setRenameTarget(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => void submitRename()}
              >
                保存
              </Button>
            </div>
          </div>
        </div>
      )}

      {tagTarget && (
        <TagEditorDialog
          item={tagTarget}
          onClose={() => setTagTarget(null)}
          onSaved={(tags) => {
            setItems((prev) =>
              prev.map((row) =>
                row.id === tagTarget.id ? { ...row, tags } : row,
              ),
            );
            // 侧栏的标签列表与计数也要跟着刷新。
            bump();
          }}
        />
      )}
    </div>
  );
}