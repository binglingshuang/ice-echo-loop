import { call } from "./client";
import type { TagRow } from "./types";

export const tagApi = {
  /** 全部标签及关联素材数，按名称排序。 */
  list: () => call<TagRow[]>("tag_list"),
  /** 覆盖式设置某个素材的标签，返回落库后的标签名。 */
  setForMedia: (id: string, tags: string[]) =>
    call<string[]>("media_set_tags", { id, tags }),
  /** 删除标签本身：所有素材上的该标签一并移除，素材不受影响。 */
  remove: (id: string) => call<void>("tag_delete", { id }),
};