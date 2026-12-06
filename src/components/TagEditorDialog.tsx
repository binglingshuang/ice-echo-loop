import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { tagApi, type MediaRow, type TagRow } from "../api";
import { Button } from "../ui/Button";
import { toast } from "../ui/toast";

interface TagEditorDialogProps {
  item: MediaRow;
  onClose: () => void;
  /** 保存成功，带回落库后的标签列表。 */
  onSaved: (tags: string[]) => void;
}

const MAX_TAGS = 20;
const MAX_NAME_LENGTH = 24;

function normalizeName(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim();
}

function containsName(list: string[], name: string): boolean {
  return list.some((entry) => entry.toLowerCase() === name.toLowerCase());
}

export function TagEditorDialog({ item, onClose, onSaved }: TagEditorDialogProps) {
  const [selected, setSelected] = useState<string[]>(item.tags);
  const [allTags, setAllTags] = useState<TagRow[]>([]);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let disposed = false;
    tagApi
      .list()
      .then((rows) => {
        if (!disposed) {
          setAllTags(
            [...rows].sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN")),
          );
        }
      })
      .catch(() => {
        // 提示已由 api 层统一弹出；这里只影响「已有标签」候选。
        if (!disposed) {
          setLoadFailed(true);
        }
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function addTag(raw: string): boolean {
    const name = normalizeName(raw);
    if (!name) {
      return false;
    }
    if (name.length > MAX_NAME_LENGTH) {
      toast.error(`标签最多 ${MAX_NAME_LENGTH} 个字`);
      return false;
    }
    if (name.includes("/") || name.includes("\\")) {
      toast.error("标签不能包含斜杠");
      return false;
    }
    if (containsName(selected, name)) {
      toast.info("这个标签已经加过了");
      return false;
    }
    if (selected.length >= MAX_TAGS) {
      toast.error(`一个素材最多 ${MAX_TAGS} 个标签`);
      return false;
    }
    setSelected((prev) => [...prev, name]);
    return true;
  }

  function removeTag(name: string) {
    setSelected((prev) => prev.filter((entry) => entry !== name));
  }

  function toggleSuggestion(tag: TagRow) {
    if (containsName(selected, tag.name)) {
      removeTag(selected.find((entry) => entry.toLowerCase() === tag.name.toLowerCase()) ?? tag.name);
      return;
    }
    addTag(tag.name);
  }

  function submitInput() {
    const name = normalizeName(input);
    if (!name) {
      return;
    }
    if (addTag(name)) {
      setInput("");
    }
  }

  async function save() {
    if (saving) {
      return;
    }
    // 输入框里还有没回车确认的标签时，保存前先收进来。
    const pendingName = normalizeName(input);
    let next = selected;
    if (pendingName && !containsName(next, pendingName)) {
      if (pendingName.length > MAX_NAME_LENGTH) {
        toast.error(`标签最多 ${MAX_NAME_LENGTH} 个字`);
        return;
      }
      if (pendingName.includes("/") || pendingName.includes("\\")) {
        toast.error("标签不能包含斜杠");
        return;
      }
      if (next.length >= MAX_TAGS) {
        toast.error(`一个素材最多 ${MAX_TAGS} 个标签`);
        return;
      }
      next = [...next, pendingName];
    }

    setSaving(true);
    try {
      const stored = await tagApi.setForMedia(item.id, next);
      onSaved(stored);
      toast.success(stored.length > 0 ? "标签已更新" : "已清空标签");
      onClose();
    } catch {
      // 错误提示已由 api 层统一处理。
    } finally {
      setSaving(false);
    }
  }

  const keyword = normalizeName(input).toLowerCase();
  const suggestions = useMemo(
    () =>
      allTags.filter((tag) => {
        if (containsName(selected, tag.name)) {
          return false;
        }
        return !keyword || tag.name.toLowerCase().includes(keyword);
      }),
    [allTags, selected, keyword],
  );

  return (
    <div
      className="ui-dialog-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="ui-dialog tag-dialog" role="dialog" aria-modal="true">
        <h2 className="ui-dialog-title">标签</h2>
        <p className="ui-dialog-desc">
          给《{item.title}》添加标签，一个素材可以有多个；标签同时用来在左侧筛选素材。
        </p>

        <div className="tag-edit-list" aria-label="已选标签">
          {selected.length === 0 ? (
            <span className="tag-empty">还没有标签，输入或点选下方已有标签</span>
          ) : (
            selected.map((name) => (
              <span key={name} className="tag-chip">
                {name}
                <button
                  type="button"
                  title={`移除「${name}」`}
                  aria-label={`移除「${name}」`}
                  onClick={() => removeTag(name)}
                >
                  <X size={11} />
                </button>
              </span>
            ))
          )}
        </div>

        <div className="tag-input-row">
          <input
            ref={inputRef}
            className="ui-input"
            value={input}
            maxLength={MAX_NAME_LENGTH}
            placeholder="输入新标签后按回车，如：第 1 课"
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitInput();
              }
              if (event.key === "Backspace" && !input && selected.length > 0) {
                setSelected((prev) => prev.slice(0, -1));
              }
            }}
          />
          <Button
            variant="secondary"
            icon={<Plus size={13} />}
            disabled={!normalizeName(input)}
            onClick={submitInput}
          >
            添加
          </Button>
        </div>

        {suggestions.length > 0 && (
          <div className="tag-suggest">
            <span className="tag-suggest-label">
              {loadFailed ? "已有标签暂时读取失败" : "已有标签"}
            </span>
            <div className="tag-suggest-list">
              {suggestions.map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => toggleSuggestion(tag)}
                >
                  {tag.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="ui-dialog-actions">
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={saving} onClick={() => void save()}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </div>
      </div>
    </div>
  );
}