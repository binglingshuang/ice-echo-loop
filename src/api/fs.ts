import { call } from "./client";
import type { AppPaths } from "./types";

export const fsApi = {
  appPaths: () => call<AppPaths>("fs_app_paths"),
};