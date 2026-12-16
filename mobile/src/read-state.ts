import { useSyncExternalStore } from "react";
import { markRead } from "./api";

// 列表和详情共享的内存已读集合：详情页标已读后返回列表，卡片立刻换已读底色，不必重拉列表。
const readIds = new Set<number>();
const listeners = new Set<() => void>();

function setReadLocally(id: number): void {
  if (readIds.has(id)) return;
  readIds.add(id);
  for (const listener of listeners) listener();
}

/**
 * 本地先置已读让底色立刻变化，再异步落库；失败不回滚，401 由 api 层统一处理。
 * 卡片标题外链和详情页共用这一个「乐观标已读」契约，避免两处行为漂移。
 */
export function markReadOptimistically(id: number): void {
  setReadLocally(id);
  void markRead(id).catch(() => {});
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useIsRead(item: { id: number; read: boolean }): boolean {
  const localRead = useSyncExternalStore(
    subscribe,
    () => readIds.has(item.id),
    () => false,
  );
  return item.read || localRead;
}
