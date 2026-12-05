import { call } from "./client";

export const prefApi = {
  all: () => call<Record<string, string>>("pref_all"),
  set: (key: string, value: string) => call<void>("pref_set", { key, value }),
  /** 重置全部偏好，返回重置后的完整偏好表。 */
  reset: () => call<Record<string, string>>("pref_reset"),
};