import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { badRequest, readJsonBody } from "./http.ts";
import { createItemEvaluator } from "./rules.ts";
import { createScreeningEvaluator } from "./screening.ts";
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
  startedAt: z.string().nullish(),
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

/** 每条请求条目对应一个结果，按请求顺序返回；invalid 的条目没有 id。 */
interface IngestResult {
  id: number | null;
  url: string | null;
  outcome: "inserted" | "updated" | "unchanged" | "invalid";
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
      -- 内容变了只重置模型状态；不主动清落选原因，后续规则重判会保留 disliked
      -- 等其它阶段的原因，也能在不再命中时正确恢复。
      content_hash = ?, model_status = 'pending', last_seen_at = ?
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
    const requestStartedAt = new Date().toISOString();
    const rawBody = await readJsonBody(c);
    if (!rawBody.ok) return badRequest(c, "请求体必须是 JSON");

    const parsed = ingestSchema.safeParse(rawBody.value);
    if (!parsed.success) {
      return badRequest(c, "source 或 items 不合法", {
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      });
    }
    const { source, items } = parsed.data;
    // 采集脚本按轮传 startedAt；时间解析不了时退回请求时刻，不影响入库。
    const startedAt = toIsoUtc(parsed.data.startedAt) ?? requestStartedAt;
    if (items.length > INGEST_MAX_ITEMS) {
      return c.json({ error: "too_many_items", max: INGEST_MAX_ITEMS, received: items.length }, 400);
    }

    // 单条结构错误只记无效，不让整批失败；缺标题、网址或网址解析失败同理。
    // results 先按请求顺序铺满 invalid，处理成功后再按原下标回填，保证响应顺序稳定。
    const results: IngestResult[] = items.map(() => ({ id: null, url: null, outcome: "invalid" }));
    const validItems: { item: ItemInput; url: string; index: number }[] = [];
    let invalid = 0;
    for (const [index, rawItem] of items.entries()) {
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
      validItems.push({ item: item.data, url, index });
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
    // 整批复用同一份规则和上下限快照：这批条目入库后马上判定，避免逐条重新编译或查库。
    const evaluateItem = createItemEvaluator(db);
    const evaluateScreening = createScreeningEvaluator(db);
    let runId: number;

    db.exec("BEGIN IMMEDIATE");
    try {
      for (const { item, url, index } of validItems) {
        const hash = contentHash(item);
        const externalId = externalIdText(item.externalId);
        const existing = findItem.get(url) as StoredItem | undefined;

        // 外键唯一约束按（信源, 外部编号）；不同网址撞编号时这条无效，不能覆盖另一条条目。
        if (externalId !== null) {
          const conflict = findExternalId.get(source, externalId) as { id: number } | undefined;
          if (conflict && conflict.id !== existing?.id) {
            counts.invalid += 1;
            results[index] = { id: null, url, outcome: "invalid" };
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
        // 数字筛选依赖标签，必须等本轮 item_tags 写完后才能判定；屏蔽规则不看标签。
        let needsScreening = false;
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
          results[index] = { id: itemId, url, outcome: "inserted" };
          // 被屏蔽的条目照常入库，判定结果写进 block_hits 和 rejection_reason。
          evaluateItem(itemId);
          needsScreening = true;
        } else if (existing.content_hash === hash) {
          // 内容没变：不碰模型状态，也不重新计算；只留下一笔“刚又见到”的时间。
          // 按“内容没变就什么都不做”，即使这次请求带了新的标签，也不重新判定数字筛选。
          touchItem.run(now, existing.id);
          itemId = existing.id;
          counts.unchanged += 1;
          results[index] = { id: itemId, url, outcome: "unchanged" };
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
          results[index] = { id: itemId, url, outcome: "updated" };
          // 内容变了模型状态会重置，落选原因交给规则按新内容重判。
          evaluateItem(itemId);
          needsScreening = true;
        }

        // keyword 属于某个标签，tagIds 漏传时用它补上归属，避免关键词信息丢失。
        const effectiveTagIds = new Set(item.tagIds);
        const keywordTag = item.keywordId == null ? undefined : keywordTags.get(item.keywordId);
        if (keywordTag !== undefined) effectiveTagIds.add(keywordTag);
        // 关键词只属于一个标签：只有它自己的标签记录来源，其它标签的来源留空，
        // 否则多标签条目会把同一关键词错记到别的标签上。
        for (const tagId of effectiveTagIds) {
          upsertItemTag.run(itemId, tagId, tagId === keywordTag ? item.keywordId! : null);
        }
        // 只对入库或内容变了的条目判定；内容没变的条目即使标签有变化也不重算（内容没变就什么都不做）。
        if (needsScreening) evaluateScreening(itemId);
      }

      // inserted_count 只记新建条目；更新没有重新“入库”，但仍写运行记录。
      const result = insertRun.run(source, startedAt, new Date().toISOString(), counts.received, counts.inserted);
      runId = Number(result.lastInsertRowid);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    return c.json({ ok: true, source, ...counts, runId, results });
  };
}

export function createIngestFailureHandler(db: DatabaseSync) {
  const insertFailure = db.prepare(`
    INSERT INTO collection_runs (source, started_at, finished_at, status, received_count, inserted_count, error)
    VALUES (?, ?, ?, 'failed', 0, 0, ?)
  `);

  return async (c: Context) => {
    const rawBody = await readJsonBody(c);
    if (!rawBody.ok) return badRequest(c, "请求体必须是 JSON");

    const parsed = failureSchema.safeParse(rawBody.value);
    if (!parsed.success) {
      return badRequest(c, "source 或 error 不合法", {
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
