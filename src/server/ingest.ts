import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { createItemEvaluator } from "./rules.ts";
import { normalizeUrl } from "./url.ts";

/** 每批上限来自 spec；超限整批拒绝，避免半批写入。 */
export const INGEST_MAX_ITEMS = 500;
/** 带字幕的 500 条可能有几十 MB；留出余量但仍保留明确上限。 */
export const INGEST_BODY_LIMIT_BYTES = 64 * 1024 * 1024;

const SOURCES = ["bilibili", "x", "wechat", "manual"] as const;
const COLLECTION_METHODS = ["keyword", "account", "manual"] as const;

const sourceSchema = z.enum(SOURCES);
const jsonObjectSchema = z.record(z.string(), z.unknown());

const itemSchema = z.object({
  title: z.string().trim().min(1),
  url: z.string().trim().min(1),
  author: z.string().nullish(),
  publishedAt: z.string().nullish(),
  summary: z.string().nullish(),
  content: z.string().nullish(),
  transcript: z.string().nullish(),
  engagement: jsonObjectSchema.nullish(),
  externalId: z.union([z.string(), z.number()]).nullish(),
  collectionMethod: z.enum(COLLECTION_METHODS).default("keyword"),
  searchTerm: z.string().nullish(),
  collectionConditions: jsonObjectSchema.nullish(),
  tagIds: z.array(z.number().int().positive()).default([]),
  keywordId: z.number().int().positive().nullish(),
});

const ingestSchema = z.object({
  source: sourceSchema,
  items: z.array(z.unknown()),
});

const failureSchema = z.object({
  source: sourceSchema,
  error: z.string().trim().min(1),
  startedAt: z.string().nullish(),
});

type ItemInput = z.infer<typeof itemSchema>;

interface StoredItem {
  id: number;
  content_hash: string;
}

interface IngestCounts {
  received: number;
  inserted: number;
  updated: number;
  unchanged: number;
  invalid: number;
}

/** 内容哈希只覆盖会改变判断依据的四个字段；采集条件和互动数据变化不触发重算。 */
export function contentHash(item: Pick<ItemInput, "title" | "summary" | "content" | "transcript">): string {
  const payload = [item.title, item.summary ?? null, item.content ?? null, item.transcript ?? null];
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

/** 统一存 ISO 8601 UTC；解析不了的返回 null，表示发布时间未知。 */
function toIsoUtc(value: string | null | undefined): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString();
}

function jsonText(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

function externalIdText(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function invalidRequest(c: Context, message: string, extra: Record<string, unknown> = {}) {
  return c.json({ error: "invalid_request", message, ...extra }, 400);
}

async function readJsonBody(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

function rowsWithIds(db: DatabaseSync, table: "tags" | "keywords", ids: readonly number[]): { id: number; tag_id?: number }[] {
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(", ");
  return db.prepare(`SELECT id${table === "keywords" ? ", tag_id" : ""} FROM ${table} WHERE id IN (${placeholders})`).all(...ids) as {
    id: number;
    tag_id?: number;
  }[];
}

export const ingestBodyLimit: MiddlewareHandler = bodyLimit({
  maxSize: INGEST_BODY_LIMIT_BYTES,
  onError: (c) => c.json({ error: "payload_too_large", limit: INGEST_BODY_LIMIT_BYTES }, 413),
});

export function createIngestHandler(db: DatabaseSync) {
  const findItem = db.prepare("SELECT id, content_hash FROM items WHERE url_normalized = ?");
  const findExternalId = db.prepare("SELECT id FROM items WHERE source = ? AND external_id = ?");
  const insertItem = db.prepare(`
    INSERT INTO items (
      source, collection_method, search_term, collection_conditions, url, url_normalized, external_id,
      title, author, published_at, summary, content, transcript, engagement, content_hash, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateItem = db.prepare(`
    UPDATE items SET
      source = ?, collection_method = ?, search_term = ?, collection_conditions = ?, url = ?, external_id = ?,
      title = ?, author = ?, published_at = ?, summary = ?, content = ?, transcript = ?, engagement = ?,
      content_hash = ?, model_status = 'pending', rejection_reason = NULL, last_seen_at = ?
    WHERE id = ?
  `);
  const touchItem = db.prepare("UPDATE items SET last_seen_at = ? WHERE id = ?");
  const upsertItemTag = db.prepare(`
    INSERT INTO item_tags (item_id, tag_id, keyword_id) VALUES (?, ?, ?)
    ON CONFLICT (item_id, tag_id) DO UPDATE SET keyword_id = excluded.keyword_id
  `);
  const insertRun = db.prepare(`
    INSERT INTO collection_runs (source, started_at, finished_at, status, received_count, inserted_count)
    VALUES (?, ?, ?, 'succeeded', ?, ?)
  `);

  return async (c: Context) => {
    const startedAt = new Date().toISOString();
    const rawBody = await readJsonBody(c);
    if (!rawBody.ok) return invalidRequest(c, "请求体必须是 JSON");

    const parsed = ingestSchema.safeParse(rawBody.value);
    if (!parsed.success) {
      return invalidRequest(c, "source 或 items 不合法", {
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
    }
    const { source, items } = parsed.data;
    if (items.length > INGEST_MAX_ITEMS) {
      return c.json({ error: "too_many_items", max: INGEST_MAX_ITEMS, received: items.length }, 400);
    }

    // 单条结构错误只记无效，不让整批失败；缺标题、网址或网址解析失败同理。
    const validItems: { item: ItemInput; url: string }[] = [];
    let invalid = 0;
    for (const rawItem of items) {
      const item = itemSchema.safeParse(rawItem);
      if (!item.success) {
        invalid += 1;
        continue;
      }
      const url = normalizeUrl(item.data.url);
      if (!url) {
        invalid += 1;
        continue;
      }
      validItems.push({ item: item.data, url });
    }

    // 标签和关键词是外键，先整批校验再写入，任何缺失都整批拒绝，避免部分入库。
    const tagIds = [...new Set(validItems.flatMap(({ item }) => item.tagIds))];
    const keywordIds = [...new Set(validItems.flatMap(({ item }) => (item.keywordId == null ? [] : [item.keywordId])))];
    const existingTags = new Set(rowsWithIds(db, "tags", tagIds).map((row) => row.id));
    const missingTagIds = tagIds.filter((id) => !existingTags.has(id));
    if (missingTagIds.length) {
      return c.json({ error: "unknown_tag_ids", tagIds: missingTagIds }, 400);
    }
    const keywordRows = rowsWithIds(db, "keywords", keywordIds);
    const keywordTags = new Map(keywordRows.map((row) => [row.id, row.tag_id!]));
    const missingKeywordIds = keywordIds.filter((id) => !keywordTags.has(id));
    if (missingKeywordIds.length) {
      return c.json({ error: "unknown_keyword_id", keywordId: missingKeywordIds[0], keywordIds: missingKeywordIds }, 400);
    }

    const counts: IngestCounts = { received: items.length, inserted: 0, updated: 0, unchanged: 0, invalid };
    const now = new Date().toISOString();
    // 整批复用同一份规则快照：这批条目入库后马上判定，减少重复编译正则。
    const evaluateItem = createItemEvaluator(db);
    let runId: number;

    db.exec("BEGIN IMMEDIATE");
    try {
      for (const { item, url } of validItems) {
        const hash = contentHash(item);
        const externalId = externalIdText(item.externalId);
        const existing = findItem.get(url) as StoredItem | undefined;

        // 外键唯一约束按（信源, 外部编号）；不同网址撞编号时这条无效，不能覆盖另一条条目。
        if (externalId !== null) {
          const conflict = findExternalId.get(source, externalId) as { id: number } | undefined;
          if (conflict && conflict.id !== existing?.id) {
            counts.invalid += 1;
            continue;
          }
        }

        const collectionConditions = jsonText(item.collectionConditions);
        const engagement = jsonText(item.engagement);
        const publishedAt = toIsoUtc(item.publishedAt);
        const author = item.author?.trim() ? item.author : null;
        const summary = item.summary ?? null;
        const content = item.content ?? null;
        const transcript = item.transcript ?? null;
        const searchTerm = item.searchTerm ?? null;

        let itemId: number;
        if (!existing) {
          const result = insertItem.run(
            source,
            item.collectionMethod,
            searchTerm,
            collectionConditions,
            item.url,
            url,
            externalId,
            item.title,
            author,
            publishedAt,
            summary,
            content,
            transcript,
            engagement,
            hash,
            now,
          );
          itemId = Number(result.lastInsertRowid);
          counts.inserted += 1;
          // 被屏蔽的条目照常入库，判定结果写进 block_hits 和 rejection_reason。
          evaluateItem(itemId);
        } else if (existing.content_hash === hash) {
          // 内容没变：不碰模型状态，也不重新计算；只留下一笔“刚又见到”的时间。
          touchItem.run(now, existing.id);
          itemId = existing.id;
          counts.unchanged += 1;
        } else {
          updateItem.run(
            source,
            item.collectionMethod,
            searchTerm,
            collectionConditions,
            item.url,
            externalId,
            item.title,
            author,
            publishedAt,
            summary,
            content,
            transcript,
            engagement,
            hash,
            now,
            existing.id,
          );
          itemId = existing.id;
          counts.updated += 1;
          // 内容变了会清空模型状态和原因，所以按当前规则重新判定一次。
          evaluateItem(itemId);
        }

        // keyword 属于某个标签，tagIds 漏传时用它补上归属，避免关键词信息丢失。
        const effectiveTagIds = new Set(item.tagIds);
        const keywordTag = item.keywordId == null ? undefined : keywordTags.get(item.keywordId);
        if (keywordTag !== undefined) effectiveTagIds.add(keywordTag);
        for (const tagId of effectiveTagIds) upsertItemTag.run(itemId, tagId, item.keywordId ?? null);
      }

      // inserted_count 只记新建条目；更新没有重新“入库”，但仍写运行记录。
      const result = insertRun.run(source, startedAt, new Date().toISOString(), counts.received, counts.inserted);
      runId = Number(result.lastInsertRowid);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    return c.json({ ok: true, source, ...counts, runId });
  };
}

export function createIngestFailureHandler(db: DatabaseSync) {
  const insertFailure = db.prepare(`
    INSERT INTO collection_runs (source, started_at, finished_at, status, received_count, inserted_count, error)
    VALUES (?, ?, ?, 'failed', 0, 0, ?)
  `);

  return async (c: Context) => {
    const rawBody = await readJsonBody(c);
    if (!rawBody.ok) return invalidRequest(c, "请求体必须是 JSON");

    const parsed = failureSchema.safeParse(rawBody.value);
    if (!parsed.success) {
      return invalidRequest(c, "source 或 error 不合法", {
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
    }

    const finishedAt = new Date().toISOString();
    // 开始时间解析不了时退回结束时间：失败上报本身不应该被时间格式挡住。
    const startedAt = toIsoUtc(parsed.data.startedAt) ?? finishedAt;
    const result = insertFailure.run(parsed.data.source, startedAt, finishedAt, parsed.data.error);
    return c.json({ ok: true, id: Number(result.lastInsertRowid) });
  };
}
