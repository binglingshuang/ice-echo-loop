import { convertFileSrc } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";

/**
 * 播放通道的唯一入口：库内相对路径（`media/{uuid}.mp4`）→ 应用数据目录绝对路径 → asset URL。
 *
 * 库里只存相对路径，所以整份数据目录搬到别的机器 / 别的盘符仍然能用；
 * 中文、空格、括号只在导入复制阶段出现，这里的副本文件名是纯 ASCII。
 * 移动端（Android）沿用同一函数，`appDataDir` 指向应用私有目录。
 */
export async function resolveMediaPath(relativePath: string): Promise<string> {
  const root = await appDataDir();
  return join(root, relativePath);
}

/** 相对路径 → `<video src>` 可直接使用的地址（资源协议）。 */
export async function resolveMediaSrc(relativePath: string): Promise<string> {
  return convertFileSrc(await resolveMediaPath(relativePath));
}