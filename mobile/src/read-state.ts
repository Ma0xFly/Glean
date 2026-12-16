import { useSyncExternalStore } from "react";

// 列表和详情共享的内存已读集合：详情页标已读后返回列表，卡片立刻换已读底色，不必重拉列表。
const readIds = new Set<number>();
const listeners = new Set<() => void>();

export function markReadLocal(id: number): void {
  if (readIds.has(id)) return;
  readIds.add(id);
  for (const listener of listeners) listener();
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
