import { useEffect, useState } from "react";
import type { ImportItemResult } from "../api/import";
import { Button } from "../ui/Button";
import { useImportStore } from "../ui/importStore";
import { Tag, type TagVariant } from "../ui/Tag";

const STATUS: Record<string, { label: string; variant: TagVariant }> = {
  ok: { label: "成功", variant: "ok" },
  skipped: { label: "跳过", variant: "warn" },
  failed: { label: "失败", variant: "err" },
};

function statusOf(item: ImportItemResult) {
  return STATUS[item.status] ?? { label: item.status, variant: "neutral" as const };
}

export function ImportProgressDialog() {
  const status = useImportStore((state) => state.status);
  const fileName = useImportStore((state) => state.fileName);
  const index = useImportStore((state) => state.index);
  const total = useImportStore((state) => state.total);
  const copiedBytes = useImportStore((state) => state.copiedBytes);
  const totalBytes = useImportStore((state) => state.totalBytes);
  const phase = useImportStore((state) => state.phase);
  const summary = useImportStore((state) => state.summary);
  const cancel = useImportStore((state) => state.cancel);
  const dismissSummary = useImportStore((state) => state.dismissSummary);
  const [detailsOpen, setDetailsOpen] = useState(false);

  useEffect(() => {
    setDetailsOpen(false);
  }, [summary?.jobId]);

  if (status === "running") {
    const percent =
      totalBytes > 0
        ? Math.min(100, Math.round((copiedBytes / totalBytes) * 100))
        : 0;

    return (
      <div className="ui-dialog-overlay">
        <div className="ui-dialog import-dialog" role="dialog" aria-modal="true">
          <h2 className="ui-dialog-title">正在导入素材</h2>
          <p className="ui-dialog-desc import-file">{fileName || "准备中…"}</p>

          <div className="import-meta">
            <span>
              {phase === "staging"
              ? "读取所选文件"
              : phase === "hashing"
                ? "校验文件"
                : "复制中"}
              {total > 0 ? ` · ${index}/${total}` : ""}
            </span>
            <span>{percent}%</span>
          </div>

          <div className="import-bar">
            <i style={{ width: `${percent}%` }} />
          </div>

          <div className="ui-dialog-actions">
            <Button variant="ghost" onClick={() => void cancel()}>
              取消导入
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!summary) {
    return null;
  }

  return (
    <div className="ui-dialog-overlay">
      <div className="ui-dialog import-dialog" role="dialog" aria-modal="true">
        <h2 className="ui-dialog-title">导入结果</h2>
        <p className="ui-dialog-desc">
          成功 {summary.succeeded} · 跳过 {summary.skipped} · 失败 {summary.failed}
          {summary.canceled && "（已取消，剩余文件未处理）"}
        </p>

        {summary.items.length > 0 && (
          <>
            <button
              type="button"
              className="import-detail-toggle"
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {detailsOpen ? "收起明细" : "查看明细"}
            </button>

            {detailsOpen && (
              <ul className="import-items">
                {summary.items.map((item, itemIndex) => {
                  const statusInfo = statusOf(item);
                  return (
                    <li className="import-item" key={`${item.fileName}-${itemIndex}`}>
                      <Tag variant={statusInfo.variant}>{statusInfo.label}</Tag>
                      <div className="import-item-body">
                        <div className="import-item-name">
                          {item.fileName || "（未知文件）"}
                        </div>
                        {item.reason && (
                          <div className="import-item-reason">{item.reason}</div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}

        <div className="ui-dialog-actions">
          <Button variant="primary" onClick={dismissSummary}>
            关闭
          </Button>
        </div>
      </div>
    </div>
  );
}