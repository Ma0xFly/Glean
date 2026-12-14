import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";

export type BookmarkToggleResult =
  | { ok: true; itemId: number; bookmarked: boolean }
  | { ok: false; code: "not_found" };

/**
 * 切换收藏：先确认条目存在再插入或删除，事务保证并发点击不会留下相反状态。
 * 只读写 bookmarks，不碰 feedback 和 items.rejection_reason，所以淘汰或反馈都不影响收藏标记。
 */
export function toggleBookmark(db: DatabaseSync, itemId: number): BookmarkToggleResult {
  if (!Number.isInteger(itemId) || itemId <= 0) return { ok: false, code: "not_found" };

  db.exec("BEGIN IMMEDIATE");
  try {
    const item = db.prepare("SELECT id FROM items WHERE id = ?").get(itemId) as { id: number } | undefined;
    if (!item) {
      db.exec("ROLLBACK");
      return { ok: false, code: "not_found" };
    }

    const existing = db.prepare("SELECT 1 FROM bookmarks WHERE item_id = ?").get(itemId);
    if (existing) {
      db.prepare("DELETE FROM bookmarks WHERE item_id = ?").run(itemId);
      db.exec("COMMIT");
      return { ok: true, itemId, bookmarked: false };
    }

    db.prepare("INSERT INTO bookmarks (item_id) VALUES (?)").run(itemId);
    db.exec("COMMIT");
    return { ok: true, itemId, bookmarked: true };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function registerBookmarkRoutes(app: Hono, db: DatabaseSync): void {
  app.post("/api/items/:id/bookmark", (c) => {
    // 非法编号和查无此条都返回 404，和详情、反馈接口同一口径。
    // body 可为空，因此不解析请求体，直接切换。
    const result = toggleBookmark(db, Number(c.req.param("id")));
    if (!result.ok) return c.json({ error: "not_found", message: "条目不存在" }, 404);
    return c.json({ itemId: result.itemId, bookmarked: result.bookmarked });
  });
}
