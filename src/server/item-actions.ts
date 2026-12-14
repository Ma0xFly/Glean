import type { DatabaseSync } from "node:sqlite";
import { toggleBookmark } from "./bookmarks.ts";
import { saveFeedbackSubmission } from "./feedback.ts";

const BOOKMARK_INTENT = "bookmark";

export type ItemFormSubmission =
  | { ok: true }
  | { ok: false; status: 400 | 404; error: string; message: string };

/**
 * 四个列表/详情页的表单提交共用：intent=bookmark 时切换收藏，其余按反馈校验并写入。
 * 条目编号由调用方给出（详情页认路由参数，列表页认表单隐藏字段），避免两套校验口径。
 */
export function saveItemFormSubmission(db: DatabaseSync, itemId: number, form: FormData): ItemFormSubmission {
  if (form.get("intent") === BOOKMARK_INTENT) {
    const result = toggleBookmark(db, itemId);
    if (!result.ok) return { ok: false, status: 404, error: "not_found", message: "条目不存在" };
    return { ok: true };
  }
  const result = saveFeedbackSubmission(db, itemId, form);
  return result.ok ? { ok: true } : result;
}
