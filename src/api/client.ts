import { invoke } from "@tauri-apps/api/core";
import { useToastStore } from "../ui/toast";

/** Rust 命令层统一错误：`AppError { code, message }`。 */
export class ApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

function normalize(raw: unknown): ApiError {
  if (typeof raw === "object" && raw !== null) {
    const maybe = raw as { code?: unknown; message?: unknown };
    if (typeof maybe.code === "string" && typeof maybe.message === "string") {
      return new ApiError(maybe.code, maybe.message);
    }
  }
  if (typeof raw === "string") {
    return new ApiError("unknown", raw);
  }
  return new ApiError("unknown", "操作失败，请稍后重试");
}

/**
 * 调用 Tauri 命令；失败时自动弹中文 toast 并抛出 `ApiError`。
 * 需要静默处理的调用请自行 catch，toast 已在抛出前展示。
 */
export async function call<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (raw) {
    const error = normalize(raw);
    useToastStore.getState().show("error", error.message);
    throw error;
  }
}