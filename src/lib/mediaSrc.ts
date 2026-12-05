import { convertFileSrc } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import { fsApi } from "../api/fs";

/**
 * 播放通道的唯一入口：库内相对路径（`media/{uuid}.mp4`）→ 数据目录绝对路径 → asset URL。
 *
 * 数据目录可以在设置里改到别的盘（D-46），所以根路径以 Rust 侧实际生效的
 * `dataDir` 为准，不能直接用 `appDataDir()`；接口不可用时才回退到默认目录。
 * 库里只存相对路径，所以整份数据目录搬到别的机器 / 别的盘符仍然能用。
 */
let cachedRoot: string | null = null;

async function dataRoot(): Promise<string> {
  if (cachedRoot) {
    return cachedRoot;
  }
  try {
    const paths = await fsApi.appPaths();
    cachedRoot = paths.dataDir;
    return cachedRoot;
  } catch {
    return appDataDir();
  }
}

export async function resolveMediaPath(relativePath: string): Promise<string> {
  const root = await dataRoot();
  return join(root, relativePath);
}

/** 相对路径 → `<video src>` 可直接使用的地址（资源协议）。 */
export async function resolveMediaSrc(relativePath: string): Promise<string> {
  return convertFileSrc(await resolveMediaPath(relativePath));
}