import type { DatabaseSync } from "node:sqlite";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { contentHash } from "./ingest.ts";
import { evaluateItemBlocking } from "./rules.ts";
import { normalizeUrl } from "./url.ts";

/** 手动添加的错误都带 HTTP 状态和机器可读的 code，页面 action 与接口共用同一份判断。 */
export class ManualItemError extends Error {
  readonly status: 400 | 409;
  readonly code: "invalid_url" | "duplicate";
  readonly itemId: number | undefined;

  constructor(status: 400 | 409, code: "invalid_url" | "duplicate", message: string, itemId?: number) {
    super(message);
    this.name = "ManualItemError";
    this.status = status;
    this.code = code;
    this.itemId = itemId;
  }
}

const manualSchema = z.object({
  url: z.string().trim().min(1),
  title: z.string().nullish(),
});

export interface ManualItemResult {
  id: number;
}

/**
 * 入库一条手动添加的条目。
 * 标题不填时用用户贴的原始网址兜底，因为 items.title 是 NOT NULL，且采集脚本抓不到标题时也需要一个可辨认的名字。
 * 互动数据留空：手动添加拿不到播放、点赞这些计数，后续数字筛选按 spec 直接放行。
 */
export function createManualItem(db: DatabaseSync, rawInput: unknown): ManualItemResult {
  const parsed = manualSchema.safeParse(rawInput);
  if (!parsed.success) throw new ManualItemError(400, "invalid_url", "请填写网址");

  const url = parsed.data.url;
  const urlNormalized = normalizeUrl(url);
  if (!urlNormalized) throw new ManualItemError(400, "invalid_url", "网址必须是 http 或 https 链接");

  // 全库去重键是归一化网址；先查一次是为了把重复变成可提示的 409，而不是让唯一约束报错。
  const existing = db.prepare("SELECT id FROM items WHERE url_normalized = ?").get(urlNormalized) as
    | { id: number }
    | undefined;
  if (existing) throw new ManualItemError(409, "duplicate", "这个网址已经添加过了", Number(existing.id));

  const title = parsed.data.title?.trim() || url;
  const id = Number(
    db
      .prepare(
        `INSERT INTO items (source, collection_method, url, url_normalized, title, engagement, content_hash, model_status)
         VALUES ('manual', 'manual', ?, ?, ?, NULL, ?, 'pending')`,
      )
      .run(url, urlNormalized, title, contentHash({ title, summary: null, content: null, transcript: null }))
      .lastInsertRowid,
  );

  // 手动添加也是入库：屏蔽规则对它的生效范围包括 'manual'，命中后写 rejection_reason 和命中记录。
  evaluateItemBlocking(db, id);
  return { id };
}

async function readJsonBody(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

export function registerManualRoutes(app: Hono, db: DatabaseSync): void {
  app.post("/api/manual-items", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return c.json({ error: "invalid_request", message: "请求体必须是 JSON" }, 400);

    try {
      const { id } = createManualItem(db, body.value);
      return c.json({ id, itemId: id }, 201);
    } catch (error) {
      if (error instanceof ManualItemError) {
        const payload = { error: error.code, message: error.message, ...(error.itemId === undefined ? {} : { itemId: error.itemId }) };
        return c.json(payload, error.status);
      }
      throw error;
    }
  });
}
