import { create } from "zustand";
import { importApi, type ImportProgress, type ImportSummary } from "../api/import";
import { cancelSafPick, cleanupSafStaging, pickWithSaf } from "../api/saf";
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
  /** Android：先走系统选择器把文件复制到缓存，再交给同一套导入逻辑。 */
  startAndroid: (kind: "files" | "folder") => Promise<void>;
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

  startAndroid: async (kind) => {
    if (get().status === "running") {
      return;
    }

    set({
      status: "running",
      jobId: null,
      fileName: kind === "folder" ? "正在读取所选文件夹…" : "正在读取所选文件…",
      index: 0,
      total: 0,
      copiedBytes: 0,
      totalBytes: 0,
      phase: "staging",
      summary: null,
    });

    try {
      const result = await pickWithSaf(kind, (progress) => {
        set({
          fileName: progress.fileName,
          index: progress.index,
          total: progress.total,
          copiedBytes: progress.copiedBytes,
          totalBytes: progress.totalBytes,
        });
      });

      if (result.canceled) {
        cleanupSafStaging();
        set({ status: "idle", phase: "copying" });
        toast.info("已取消导入");
        return;
      }

      if (result.paths.length === 0) {
        cleanupSafStaging();
        set({ status: "idle", phase: "copying" });
        const reason = result.errors[0]?.reason;
        if (reason?.includes("空间不足")) {
          // 预检失败时把「需要 / 可用」原样给用户看
          toast.error(reason);
        } else if (reason) {
          toast.error(`没有可导入的文件：${reason}`);
        } else {
          toast.error("没有可导入的音视频文件");
        }
        return;
      }

      if (result.errors.length > 0) {
        toast.info(
          `有 ${result.errors.length} 个文件未能读取：${result.errors[0].reason}`,
        );
      }

      set({
        phase: "hashing",
        fileName: "",
        index: 0,
        total: 0,
        copiedBytes: 0,
        totalBytes: 0,
      });
      // 选目录：把暂存目录整体交给 Rust，由它按「同目录同名」规则配对字幕；
      // 选文件：逐个路径传入，字幕靠同目录同名自动配对。
      const paths = result.stagingDir ? [result.stagingDir] : result.paths;
      const jobId = await importApi.start(paths);
      set({ jobId });
    } catch {
      cleanupSafStaging();
      set({ status: "idle", phase: "copying" });
    }
  },

  cancel: async () => {
    const { jobId, phase } = get();

    // 还在系统选择器 / 缓存复制阶段：让原生侧停下并删掉半成品
    if (phase === "staging") {
      cancelSafPick();
      return;
    }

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
      cleanupSafStaging();
      toast.info(
        `已取消导入（已完成 ${summary.succeeded}，跳过 ${summary.skipped}）`,
      );
      return;
    }

    cleanupSafStaging();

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