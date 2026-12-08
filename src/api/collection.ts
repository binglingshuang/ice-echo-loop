import { call } from "./client";
import type {
  CollectionRow,
  CollectionSource,
  CollectionTagCount,
  CollectionTagRef,
  CollectionToggleResult,
} from "./types";

export const collectionApi = {
  /** 收藏列表，按收藏时间倒序；两个筛选都可省，同时传即「且」。 */
  list: (filters?: { sourceMediaId?: string; tagId?: string }) =>
    call<CollectionRow[]>("collection_list", {
      sourceMediaId: filters?.sourceMediaId ?? null,
      tagId: filters?.tagId ?? null,
    }),
  /** 收藏 / 取消收藏某一句（幂等切换）。 */
  toggle: (subtitleId: string, cueIndex: number, tags: string[] = []) =>
    call<CollectionToggleResult>("collection_toggle", {
      subtitleId,
      cueIndex,
      tags,
    }),
  /** 该字幕下已收藏的句序号，播放页初始化星标用。 */
  collectedCues: (subtitleId: string) =>
    call<number[]>("collection_collected_cues", { subtitleId }),
  /** 覆盖式更新标签，传空数组即清空。 */
  updateTags: (id: number, tags: string[]) =>
    call<CollectionTagRef[]>("collection_update_tags", { id, tags }),
  /** 批量删除；单条删除传一元数组。返回实际删除条数。 */
  remove: (ids: number[]) => call<number>("collection_delete", { ids }),
  /** 来源筛选下拉。 */
  sources: () => call<CollectionSource[]>("collection_sources"),
  /** 标签筛选下拉。 */
  tags: () => call<CollectionTagCount[]>("collection_tags"),
  /** 收藏总数，侧栏角标用。 */
  count: () => call<number>("collection_count"),
};