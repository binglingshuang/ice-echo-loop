import { create } from "zustand";

export type ToastKind = "error" | "success" | "info";

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastState {
  items: ToastItem[];
  show: (kind: ToastKind, message: string) => void;
  dismiss: (id: number) => void;
}

let seq = 1;

export const useToastStore = create<ToastState>((set) => ({
  items: [],
  show: (kind, message) => {
    const id = seq++;
    set((state) => ({ items: [...state.items, { id, kind, message }] }));
    window.setTimeout(() => {
      set((state) => ({ items: state.items.filter((item) => item.id !== id) }));
    }, 3200);
  },
  dismiss: (id) => {
    set((state) => ({ items: state.items.filter((item) => item.id !== id) }));
  },
}));

export const toast = {
  error: (message: string) => useToastStore.getState().show("error", message),
  success: (message: string) => useToastStore.getState().show("success", message),
  info: (message: string) => useToastStore.getState().show("info", message),
};