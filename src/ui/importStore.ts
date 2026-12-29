import { create } from "zustand";
import { importApi, type ImportProgress, type ImportSummary } from "../api/import";
import { toast } from "./toast";

interface ImportStore {
  status: "idle" | "running";
  jobId: string | null;
  fileName: string;
  index: number;
  total: number;
  copiedBytes: number;
  totalBytes: number;
  phase: string;
  summary: ImportSummary | null;
  /** 每次导入结束自增，库页据此刷新。 */
  version: number;
  start: (paths: string[]) => Promise<void>;
  cancel: () => Promise<void>;
  handleProgress: (progress: ImportProgress) => void;
  handleDone: (summary: ImportSummary) => void;
  dismissSummary: () => void;
  /** 素材被重命名、移除或删除后调用，通知库页与侧栏刷新。 */
  bump: () => void;
}

export const useImportStore = create<ImportStore>((set, get) => ({
  status: "idle",
  jobId: null,
  fileName: "",
  index: 0,
  total: 0,
  copiedBytes: 0,
  totalBytes: 0,
  phase: "copying",
  summary: null,
  version: 0,

  start: async (paths) => {
    if (get().status === "running" || paths.length === 0) {
      return;
    }

    set({
      status: "running",
      jobId: null,
      fileName: "",
      index: 0,
      total: 0,
      copiedBytes: 0,
      totalBytes: 0,
      phase: "copying",
      summary: null,
    });

    try {
      const jobId = await importApi.start(paths);
      set({ jobId });
    } catch {
      set({ status: "idle" });
    }
  },

  cancel: async () => {
    const { jobId } = get();
    if (!jobId) {
      return;
    }
    try {
      await importApi.cancel(jobId);
    } catch {
      // 取消失败时任务仍会继续，toast 已由 api 层提示。
    }
  },

  handleProgress: (progress) => {
    const state = get();
    if (state.status !== "running") {
      return;
    }
    if (state.jobId && state.jobId !== progress.jobId) {
      return;
    }
    set({
      jobId: progress.jobId,
      fileName: progress.fileName,
      index: progress.index,
      total: progress.total,
      copiedBytes: progress.copiedBytes,
      totalBytes: progress.totalBytes,
      phase: progress.phase,
    });
  },

  handleDone: (summary) => {
    const state = get();
    if (state.status !== "running") {
      return;
    }
    if (state.jobId && state.jobId !== summary.jobId) {
      return;
    }

    set({
      status: "idle",
      summary,
      version: state.version + 1,
      jobId: null,
    });

    if (summary.canceled) {
      toast.info(
        `已取消导入（已完成 ${summary.succeeded}，跳过 ${summary.skipped}）`,
      );
      return;
    }

    const counts = `成功 ${summary.succeeded}，跳过 ${summary.skipped}，失败 ${summary.failed}`;
    const only = summary.items.length === 1 ? summary.items[0] : null;
    const message = only?.reason
      ? `导入完成：${counts} —— ${only.reason}`
      : `导入完成：${counts}`;

    if (summary.failed > 0) {
      toast.error(message);
    } else {
      toast.success(message);
    }
  },

  dismissSummary: () => {
    set({ summary: null });
  },

  bump: () => {
    set((state) => ({ version: state.version + 1 }));
  },
}));

let listening = false;

/** 事件只订阅一次，避免 StrictMode 重复挂载导致重复 toast。 */
export async function ensureImportEvents(): Promise<void> {
  if (listening) {
    return;
  }
  listening = true;
  await importApi.onProgress((progress) =>
    useImportStore.getState().handleProgress(progress),
  );
  await importApi.onDone((summary) =>
    useImportStore.getState().handleDone(summary),
  );
}