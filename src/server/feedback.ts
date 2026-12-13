import { randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { z } from "zod";
import { badRequest, readJsonBody } from "./http.ts";
import { evaluateItemBlocking } from "./rules.ts";

/** 原因只存一句；上限同时约束接口和页面输入框，避免两边悄悄不一致。 */
export const FEEDBACK_REASON_MAX_LENGTH = 1000;
/** 留出集固定 100 条，满了以后新反馈一律进开发集，保证验收样本不被继续稀释。 */
export const HOLDOUT_LIMIT = 100;

export type FeedbackVerdict = "up" | "down";
export type LabelSplit = "development" | "holdout";

export interface FeedbackRecord {
  verdict: FeedbackVerdict;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  split: LabelSplit;
}

const feedbackBodySchema = z.object({
  verdict: z.enum(["up", "down"]),
  reason: z.string().optional(),
});

export type ParsedFeedback =
  | { ok: true; value: { verdict: FeedbackVerdict; reason: string | null } }
  | { ok: false; message: string };

/**
 * 接口 JSON 和页面表单共用这一份校验：verdict 只允许 up/down，reason 去空白后可空。
 * 长度按去空白后的字符数算，避免首尾空格把人挡在 1000 字门外。
 */
export function parseFeedbackInput(input: unknown): ParsedFeedback {
  const parsed = feedbackBodySchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "verdict 必须是 up 或 down，reason 必须是字符串" };

  const reason = parsed.data.reason?.trim() ?? "";
  if (reason.length > FEEDBACK_REASON_MAX_LENGTH) {
    return { ok: false, message: `反馈原因不能超过 ${FEEDBACK_REASON_MAX_LENGTH} 字` };
  }
  return { ok: true, value: { verdict: parsed.data.verdict, reason: reason || null } };
}

export type SaveFeedbackResult =
  | { ok: true; feedback: FeedbackRecord }
  | { ok: false; code: "not_found" };

/**
 * 写反馈、更新条目位置、分配标注集在同一个事务里完成：
 * 任何一步失败都不会留下「有反馈却没有划分」或「划分到了但条目没挪走」的中间状态。
 * 同一条条目只有一条反馈，再次反馈只更新 verdict/reason/updated_at，标注集划分保持不变。
 */
export function saveFeedback(
  db: DatabaseSync,
  itemId: number,
  verdict: FeedbackVerdict,
  reason: string | null,
): SaveFeedbackResult {
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const item = db.prepare("SELECT id FROM items WHERE id = ?").get(itemId) as { id: number } | undefined;
    if (!item) {
      db.exec("ROLLBACK");
      return { ok: false, code: "not_found" };
    }

    const existing = db.prepare("SELECT id, created_at FROM feedback WHERE item_id = ?").get(itemId) as
      | { id: number; created_at: string }
      | undefined;

    let feedbackId: number;
    let createdAt: string;
    if (existing) {
      db.prepare("UPDATE feedback SET verdict = ?, reason = ?, updated_at = ? WHERE id = ?").run(
        verdict,
        reason,
        now,
        existing.id,
      );
      feedbackId = existing.id;
      createdAt = existing.created_at;
    } else {
      const inserted = db
        .prepare("INSERT INTO feedback (item_id, verdict, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .run(itemId, verdict, reason, now, now);
      feedbackId = Number(inserted.lastInsertRowid);
      createdAt = now;
    }

    // 👎 的条目归入落选列表，原因写「点过 👎」，可以覆盖 out_of_range（用户明确表态优先）。
    // 👍 撤销 disliked 和数字筛选写下的 out_of_range，相当于把误伤的条目救回「值得读」；
    // 两者都不碰 blocked，随后按当前规则重判一次，让屏蔽状态成为权威。
    // 这里刻意不重跑数字筛选：否则救回的条目会立刻被上下限再次判出去，救援就失效了。
    if (verdict === "down") {
      db.prepare("UPDATE items SET rejection_reason = 'disliked' WHERE id = ? AND rejection_reason IS NOT 'blocked'").run(
        itemId,
      );
    } else {
      db.prepare(
        "UPDATE items SET rejection_reason = NULL WHERE id = ? AND rejection_reason IN ('disliked', 'out_of_range')",
      ).run(itemId);
    }
    evaluateItemBlocking(db, itemId);

    const assignment = db.prepare("SELECT split FROM label_assignments WHERE feedback_id = ?").get(feedbackId) as
      | { split: LabelSplit }
      | undefined;
    let split: LabelSplit;
    if (assignment) {
      split = assignment.split;
    } else {
      const holdout = db
        .prepare("SELECT COUNT(*) AS count FROM label_assignments WHERE split = 'holdout'")
        .get() as { count: number };
      split =
        Number(holdout.count) >= HOLDOUT_LIMIT ? "development" : randomInt(2) === 0 ? "development" : "holdout";
      db.prepare("INSERT INTO label_assignments (feedback_id, split) VALUES (?, ?)").run(feedbackId, split);
    }

    db.exec("COMMIT");
    return { ok: true, feedback: { verdict, reason, createdAt, updatedAt: now, split } };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export type FeedbackSubmission =
  | { ok: true; itemId: number; feedback: FeedbackRecord }
  | { ok: false; status: 400 | 404; error: string; message: string };

/**
 * 三个页面 action 共用的反馈提交：先校验条目编号，再按接口同一套规则校验表单，
 * 最后写入反馈。调用方只负责把错误转成 HTTP 状态和重定向。
 */
export function saveFeedbackSubmission(db: DatabaseSync, itemId: number, form: FormData): FeedbackSubmission {
  if (!Number.isInteger(itemId) || itemId <= 0) {
    return { ok: false, status: 400, error: "invalid_request", message: "itemId 不合法" };
  }

  const parsed = parseFeedbackInput({
    verdict: form.get("verdict") ?? undefined,
    reason: form.get("reason") ?? undefined,
  });
  if (!parsed.ok) return { ok: false, status: 400, error: "invalid_request", message: parsed.message };

  const result = saveFeedback(db, itemId, parsed.value.verdict, parsed.value.reason);
  if (!result.ok) return { ok: false, status: 404, error: "not_found", message: "条目不存在" };
  return { ok: true, itemId, feedback: result.feedback };
}

export function registerFeedbackRoutes(app: Hono, db: DatabaseSync): void {
  app.post("/api/items/:id/feedback", async (c) => {
    const id = Number(c.req.param("id"));
    // 与详情读取一致：非法编号和查无此条对客户端都是 404，不暴露编号规则。
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: "not_found", message: "条目不存在" }, 404);

    const body = await readJsonBody(c);
    if (!body.ok) return badRequest(c, "请求体必须是 JSON");

    const parsed = parseFeedbackInput(body.value);
    if (!parsed.ok) return badRequest(c, parsed.message);

    const result = saveFeedback(db, id, parsed.value.verdict, parsed.value.reason);
    if (!result.ok) return c.json({ error: "not_found", message: "条目不存在" }, 404);
    return c.json({ feedback: result.feedback });
  });
}
