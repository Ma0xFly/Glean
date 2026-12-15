import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";

export type MarkItemReadResult =
  | { ok: true; itemId: number }
  | { ok: false; code: "not_found" };

/**
 * 标已读：列表标题外链和详情页 loader 都可能调用，INSERT OR IGNORE 保证重复标不报错、
 * 首次阅读时间不被覆盖。先确认条目存在，不存在的编号和非法编号走同一套 404 口径。
 */
export function markItemRead(db: DatabaseSync, itemId: number): MarkItemReadResult {
  if (!Number.isInteger(itemId) || itemId <= 0) return { ok: false, code: "not_found" };
  const item = db.prepare("SELECT id FROM items WHERE id = ?").get(itemId);
  if (!item) return { ok: false, code: "not_found" };

  db.prepare("INSERT OR IGNORE INTO item_reads (item_id) VALUES (?)").run(itemId);
  return { ok: true, itemId };
}

export function registerReadRoutes(app: Hono, db: DatabaseSync): void {
  app.post("/api/items/:id/read", (c) => {
    const result = markItemRead(db, Number(c.req.param("id")));
    if (!result.ok) return c.json({ error: "not_found", message: "条目不存在" }, 404);
    return c.json({ itemId: result.itemId, read: true });
  });
}
