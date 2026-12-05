import { call } from "./client";

export const prefApi = {
  all: () => call<Record<string, string>>("pref_all"),
  set: (key: string, value: string) => call<void>("pref_set", { key, value }),
};