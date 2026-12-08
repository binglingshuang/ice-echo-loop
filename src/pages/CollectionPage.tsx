import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Search, Star, Trash2 } from "lucide-react";
import {
  collectionApi,
  type CollectionRow,
  type CollectionSource,
  type CollectionTagCount,
} from "../api";
import { navigate } from "../app/router";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Select } from "../ui/Select";
import { useImportStore } from "../ui/importStore";
import { toast } from "../ui/toast";

/** 超过这个条数才启用虚拟滚动，少量卡片保持普通文档流更简单。 */
const VIRTUAL_THRESHOLD = 200;
/** 卡片最小高度估算，实际高度由 `measureElement` 校正。 */
const CARD_ESTIMATE = 92;

function formatCollectedAt(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function CollectionPage() {
  const version = useImportStore((state) => state.version);
  const bump = useImportStore((state) => state.bump);

  const [rows, setRows] = useState<CollectionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [sources, setSources] = useState<CollectionSource[]>([]);
  const [tags, setTags] = useState<CollectionTagCount[]>([]);

  const [sourceId, setSourceId] = useState("");
  const [tagId, setTagId] = useState("");

  const [batch, setBatch] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [pendingDelete, setPendingDelete] = useState<number[] | null>(null);
  const [deleting, setDeleting] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);

  const filtersActive = sourceId !== "" || tagId !== "";

  // 列表：筛选变化或收藏有增删（version 变化）时重新拉取。
  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setFailed(false);
    collectionApi
      .list({
        sourceMediaId: sourceId || undefined,
        tagId: tagId || undefined,
      })
      .then((next) => {
        if (!disposed) {
          setRows(next);
        }
      })
      .catch(() => {
        if (!disposed) {
          setFailed(true);
          setRows([]);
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
  }, [sourceId, tagId, version]);

  // 筛选下拉的可选项，同样随收藏变化刷新。
  useEffect(() => {
    let disposed = false;
    collectionApi
      .sources()
      .then((next) => {
        if (!disposed) {
          setSources(next);
        }
      })
      .catch(() => {});
    collectionApi
      .tags()
      .then((next) => {
        if (!disposed) {
          setTags(next);
        }
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [version]);

  // 当前选中的来源 / 标签已经没有收藏了，自动落回「全部」。
  useEffect(() => {
    if (sourceId && !sources.some((item) => item.mediaId === sourceId)) {
      setSourceId("");
    }
  }, [sources, sourceId]);

  useEffect(() => {
    if (tagId && !tags.some((item) => item.id === tagId)) {
      setTagId("");
    }
  }, [tags, tagId]);

  // 批量模式：Esc 退出并清空选择。
  useEffect(() => {
    if (!batch) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setBatch(false);
        setSelected(new Set());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [batch]);

  // 行数变化后把已不存在的选中项摘掉。
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) {
        return prev;
      }
      const alive = new Set(rows.map((row) => row.id));
      const next = new Set([...prev].filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [rows]);

  const virtualize = rows.length > VIRTUAL_THRESHOLD;

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => (virtualize ? scrollRef.current : null),
    estimateSize: () => CARD_ESTIMATE,
    overscan: 8,
  });

  const allSelected = rows.length > 0 && selected.size === rows.length;

  const sourceOptions = useMemo(
    () => [
      { value: "", label: "来源：全部" },
      ...sources.map((item) => ({
        value: item.mediaId,
        label: `来源：${item.fileName}`,
      })),
    ],
    [sources],
  );

  const tagOptions = useMemo(
    () => [
      { value: "", label: "标签：全部" },
      ...tags.map((item) => ({
        value: item.id,
        label: `标签：${item.name}`,
      })),
    ],
    [tags],
  );

  function exitBatch() {
    setBatch(false);
    setSelected(new Set());
  }

  function toggleSelected(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function openRow(row: CollectionRow) {
    if (batch) {
      toggleSelected(row.id);
      return;
    }
    navigate({ page: "player", id: row.mediaId, cue: row.cueIndex });
  }

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete || deleting) {
      return;
    }
    setDeleting(true);
    try {
      const removed = await collectionApi.remove(pendingDelete);
      toast.success(removed > 1 ? `已删除 ${removed} 条` : "已删除");
      setPendingDelete(null);
      if (batch) {
        exitBatch();
      }
      bump();
    } catch {
      // 错误提示已由 api 层统一处理。
    } finally {
      setDeleting(false);
    }
  }, [pendingDelete, deleting, batch, bump]);

  function clearFilters() {
    setSourceId("");
    setTagId("");
  }

  function renderCard(row: CollectionRow) {
    const isSelected = selected.has(row.id);
    return (
      <div
        className={`collection-card${batch ? " is-batch" : ""}${
          batch && isSelected ? " is-selected" : ""
        }`}
        role="button"
        tabIndex={0}
        onClick={() => openRow(row)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            openRow(row);
          }
        }}
      >
        {batch && (
          <input
            type="checkbox"
            className="collection-check"
            checked={isSelected}
            aria-label="选中这条收藏"
            onClick={(event) => event.stopPropagation()}
            onChange={() => toggleSelected(row.id)}
          />
        )}

        <div className="collection-card-body">
          <p className="collection-card-text">{row.sentenceText}</p>
          <div className="collection-card-meta">
            <span
              className="collection-card-source"
              title={row.mediaTitle || row.mediaFileName}
            >
              {row.mediaFileName}
            </span>
            <span className="collection-card-time">
              {formatCollectedAt(row.createdAt)}
            </span>
            {row.tags.length > 0 && (
              <span className="collection-card-tags">
                {row.tags.map((tag) => (
                  <span className="tag-chip" key={tag.id}>
                    {tag.name}
                  </span>
                ))}
              </span>
            )}
          </div>
        </div>

        {!batch && (
          <button
            type="button"
            className="collection-card-del"
            title="删除这条收藏"
            aria-label="删除这条收藏"
            onClick={(event) => {
              event.stopPropagation();
              setPendingDelete([row.id]);
            }}
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="page collection-page">
      <div className="collection-head">
        <div className="collection-title">
          <h2>收藏夹</h2>
          <span className="collection-count">共 {rows.length} 条</span>
        </div>

        {batch ? (
          <div className="collection-batch-actions">
            <span className="collection-selected">已选 {selected.size} 条</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setSelected(
                  allSelected ? new Set() : new Set(rows.map((row) => row.id)),
                )
              }
            >
              {allSelected ? "取消全选" : "全选"}
            </Button>
            <Button size="sm" variant="ghost" onClick={exitBatch}>
              取消
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={selected.size === 0}
              onClick={() => setPendingDelete([...selected])}
            >
              确认删除
            </Button>
          </div>
        ) : (
          rows.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setBatch(true)}
            >
              批量删除
            </Button>
          )
        )}
      </div>

      <div className="collection-filters">
        <Select
          value={sourceId}
          options={sourceOptions}
          ariaLabel="按来源筛选"
          onChange={setSourceId}
        />
        <Select
          value={tagId}
          options={tagOptions}
          ariaLabel="按标签筛选"
          onChange={setTagId}
        />
        {filtersActive && (
          <Button size="sm" variant="ghost" onClick={clearFilters}>
            清除筛选
          </Button>
        )}
      </div>

      {loading && (
        <div className="collection-list">
          {[0, 1, 2].map((key) => (
            <div className="collection-card is-skeleton" key={key}>
              <span className="skeleton-line" style={{ width: "70%" }} />
              <span className="skeleton-line" style={{ width: "38%" }} />
            </div>
          ))}
        </div>
      )}

      {!loading && failed && (
        <div className="collection-state">
          <Search size={22} />
          <span>收藏夹读取失败</span>
          <small>检查数据目录是否可写，然后重试</small>
          <Button size="sm" variant="secondary" onClick={() => bump()}>
            重试
          </Button>
        </div>
      )}

      {!loading && !failed && rows.length === 0 && (
        <div className="collection-state">
          <Star size={22} />
          {filtersActive ? (
            <>
              <span>没有符合条件的收藏</span>
              <small>换一个来源或标签，或清除筛选看全部</small>
              <Button size="sm" variant="secondary" onClick={clearFilters}>
                清除筛选
              </Button>
            </>
          ) : (
            <>
              <span>还没有收藏</span>
              <small>在播放页点句子右侧的星星，就能把这一句存起来</small>
            </>
          )}
        </div>
      )}

      {!loading && !failed && rows.length > 0 && (
        <div
          className={`collection-list${virtualize ? " is-virtual" : ""}`}
          ref={scrollRef}
        >
          {virtualize ? (
            <div
              className="collection-virtual-body"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualizer.getVirtualItems().map((virtualRow) => (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  className="collection-virtual-row"
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                >
                  {renderCard(rows[virtualRow.index])}
                </div>
              ))}
            </div>
          ) : (
            rows.map((row) => <div key={row.id}>{renderCard(row)}</div>)
          )}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete != null}
        title={
          pendingDelete && pendingDelete.length > 1
            ? `删除选中的 ${pendingDelete.length} 条收藏？`
            : "删除这条收藏？"
        }
        description="删除后无法恢复；这些句子上的标签如果已无人引用，也会一并清理。"
        confirmText={deleting ? "删除中…" : "删除"}
        tone="danger"
        onCancel={() => {
          if (!deleting) {
            setPendingDelete(null);
          }
        }}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}