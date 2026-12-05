import { create } from "zustand";

/**
 * 标题栏当前素材（D-41）：
 * 播放页加载完素材后写入，离开时清空；标题栏据此显示文件名芯片，
 * 超长标题在芯片里省略，悬停用 title 显示全文。
 */
interface TitleState {
  media: string | null;
  kind: "audio" | "video";
  setMedia: (value: string | null, kind?: "audio" | "video") => void;
}

export const useTitleStore = create<TitleState>((set) => ({
  media: null,
  kind: "video",
  setMedia: (value, kind) =>
    set((state) => ({ media: value, kind: kind ?? state.kind })),
}));