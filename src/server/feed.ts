import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";

/** 信源和采集方式的取值由入库接口约束，这里保留原始字符串，展示层负责中文名。 */
export const ITEM_SOURCES = ["bilibili", "x", "wechat", "manual"] as const;
export type ItemSource = (typeof ITEM_SOURCES)[number];
export type CollectionMethod = "keyword" | "account" | "manual";

/** 落选原因的取值和 items.rejection_reason 的 CHECK 约束保持一致。 */
export const REJECTION_REASONS = ["blocked", "out_of_range", "disliked", "below_threshold"] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export interface FeedTag {
  id: number;
  name: string;
  topicId: number;
  topicName: string;
  /** 这条关联是经哪个关键词找到的；同一条目在其它标签下为 null。 */
  keywordId: number | null;
}

/** 新料列表的一条：详情页在它之上再加正文、字幕和反馈。 */
export interface FeedItem {
  id: number;
  source: ItemSource;
  collectionMethod: CollectionMethod;
  searchTerm: string | null;
  collectionConditions: Record<string, unknown> | null;
  url: string;
  title: string;
  author: string | null;
  publishedAt: string | null;
  summary: string | null;
  engagement: Record<string, unknown> | null;
  tags: FeedTag[];
}

export interface FeedFeedback {
  verdict: "up" | "down";
  reason: string | null;
  createdAt: string;
}

/** 值得读的条目和反馈一起返回，列表页不必逐条再请求详情。 */
export interface LikedFeedItem extends FeedItem {
  feedback: FeedFeedback;
}

export interface FeedItemDetail extends FeedItem {
  content: string | null;
  transcript: string | null;
  feedback: FeedFeedback | null;
  /** blocked / disliked / out_of_range / below_threshold；未淘汰为 null。 */
  rejectionReason: string | null;
}

export interface FeedTopic {
  id: number;
  name: string;
  tags: { id: number; name: string }[];
}

export interface FeedFilter {
  topicId: number | null;
  tagId: number | null;
}

/** 落选列表在信息流筛选之外再按原因和信源收窄。 */
export interface RejectedFeedFilter extends FeedFilter {
  reason: RejectionReason | null;
  source: ItemSource | null;
}

export interface RejectedFeedItem extends FeedItem {
  rejectionReason: RejectionReason;
}

interface FeedRow {
  id: number;
  source: ItemSource;
  collection_method: CollectionMethod;
  search_term: string | null;
  collection_conditions: string | null;
  url: string;
  title: string;
  author: string | null;
  published_at: string | null;
  summary: string | null;
  content: string | null;
  transcript: string | null;
  engagement: string | null;
  rejection_reason: string | null;
}

interface FeedbackRow {
  verdict: "up" | "down";
  reason: string | null;
  created_at: string;
}

interface LikedRow extends FeedRow {
  feedback_verdict: "up";
  feedback_reason: string | null;
  feedback_created_at: string;
}

interface RejectedRow extends FeedRow {
  rejection_reason: RejectionReason;
}

const ITEM_COLUMNS = `i.id, i.source, i.collection_method, i.search_term, i.collection_conditions,
  i.url, i.title, i.author, i.published_at, i.summary, i.content, i.transcript, i.engagement, i.rejection_reason`;

/**
 * 新料只取「没有被任何筛选步骤淘汰、也还没有反馈」的条目。
 * 发布时间按 ISO 字符串比较（入库时已统一成 UTC）；未知时间排在最后，同时间用 id 倒序稳定排序。
 */
export function readFeed(db: DatabaseSync, filter: FeedFilter): FeedItem[] {
  const clauses = ["i.rejection_reason IS NULL", "NOT EXISTS (SELECT 1 FROM feedback f WHERE f.item_id = i.id)"];
  const params: number[] = [];
  pushFilterClauses(clauses, params, filter);

  const rows = db
    .prepare(
      `SELECT ${ITEM_COLUMNS}
       FROM items i
       WHERE ${clauses.join(" AND ")}
       ORDER BY (i.published_at IS NULL) ASC, i.published_at DESC, i.id DESC`,
    )
    .all(...params) as unknown as FeedRow[];

  const tags = readTagsForItems(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => toFeedItem(row, tags.get(row.id) ?? []));
}

/**
 * 值得读取点过 👍 且未被淘汰的条目：被屏蔽、超出范围等条目应同时离开新料和值得读。
 * 排序和新料一致，筛选参数也复用同一套条件；反馈随条目一起返回，页面无需再逐条查详情。
 */
export function readLikedFeed(db: DatabaseSync, filter: FeedFilter): LikedFeedItem[] {
  const clauses = ["f.verdict = 'up'", "i.rejection_reason IS NULL"];
  const params: number[] = [];
  pushFilterClauses(clauses, params, filter);

  const rows = db
    .prepare(
      `SELECT ${ITEM_COLUMNS},
         f.verdict AS feedback_verdict, f.reason AS feedback_reason, f.created_at AS feedback_created_at
       FROM items i
       JOIN feedback f ON f.item_id = i.id
       WHERE ${clauses.join(" AND ")}
       ORDER BY (i.published_at IS NULL) ASC, i.published_at DESC, i.id DESC`,
    )
    .all(...params) as unknown as LikedRow[];

  const tags = readTagsForItems(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({
    ...toFeedItem(row, tags.get(row.id) ?? []),
    feedback: { verdict: "up" as const, reason: row.feedback_reason, createdAt: row.feedback_created_at },
  }));
}

/**
 * 落选列表：所有带 rejection_reason 的条目，排序和新料一致。
 * 原因、信源、主题、标签都是可选收窄条件，互不覆盖。
 */
export function readRejectedFeed(db: DatabaseSync, filter: RejectedFeedFilter): RejectedFeedItem[] {
  const clauses = ["i.rejection_reason IS NOT NULL"];
  const params: (string | number)[] = [];
  if (filter.reason !== null) {
    clauses.push("i.rejection_reason = ?");
    params.push(filter.reason);
  }
  if (filter.source !== null) {
    clauses.push("i.source = ?");
    params.push(filter.source);
  }
  pushFilterClauses(clauses, params, filter);

  const rows = db
    .prepare(
      `SELECT ${ITEM_COLUMNS}
       FROM items i
       WHERE ${clauses.join(" AND ")}
       ORDER BY (i.published_at IS NULL) ASC, i.published_at DESC, i.id DESC`,
    )
    .all(...params) as unknown as RejectedRow[];

  const tags = readTagsForItems(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({
    ...toFeedItem(row, tags.get(row.id) ?? []),
    rejectionReason: row.rejection_reason,
  }));
}

/** 主题/标签筛选对新料和值得读含义相同；抽出来避免两个视图的条件渐渐分叉。 */
function pushFilterClauses(clauses: string[], params: (string | number)[], filter: FeedFilter): void {
  if (filter.topicId !== null) {
    // 同一条目可能挂多个标签：用 EXISTS 判断归属，避免 JOIN 出重复行。
    // 公众号条目没有标签，归主题靠作者名和订阅配置的关联。
    // 两处都用匿名占位符、按出现顺序绑定，避免以后在前方插入条件时编号错位。
    clauses.push(
      "(EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = i.id AND t.topic_id = ?) OR (i.source = 'wechat' AND EXISTS (SELECT 1 FROM wechat_subscriptions w WHERE w.topic_id = ? AND w.account_name = i.author)))",
    );
    params.push(filter.topicId, filter.topicId);
  }
  if (filter.tagId !== null) {
    clauses.push("EXISTS (SELECT 1 FROM item_tags it WHERE it.item_id = i.id AND it.tag_id = ?)");
    params.push(filter.tagId);
  }
}

/** 详情页按编号取任意状态下的条目；是否进入新料由列表查询负责。 */
export function readItemDetail(db: DatabaseSync, id: number): FeedItemDetail | null {
  const row = db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.id = ?`).get(id) as unknown as FeedRow | undefined;
  if (!row) return null;

  const tags = readTagsForItems(db, [id]).get(id) ?? [];
  const feedback = db
    .prepare("SELECT verdict, reason, created_at FROM feedback WHERE item_id = ?")
    .get(id) as unknown as FeedbackRow | undefined;

  return {
    ...toFeedItem(row, tags),
    content: row.content,
    transcript: row.transcript,
    feedback: feedback
      ? { verdict: feedback.verdict, reason: feedback.reason, createdAt: feedback.created_at }
      : null,
    rejectionReason: row.rejection_reason,
  };
}

/** 筛选栏需要全部主题和标签；没有标签的主题也要返回，否则新建主题后在页面上看不到。 */
export function readFeedTopics(db: DatabaseSync): FeedTopic[] {
  const rows = db
    .prepare(
      `SELECT tp.id AS topic_id, tp.name AS topic_name, t.id AS tag_id, t.name AS tag_name
       FROM topics tp
       LEFT JOIN tags t ON t.topic_id = tp.id
       ORDER BY tp.id, t.id`,
    )
    .all() as unknown as {
    topic_id: number;
    topic_name: string;
    tag_id: number | null;
    tag_name: string | null;
  }[];

  const topics: FeedTopic[] = [];
  const byId = new Map<number, FeedTopic>();
  for (const row of rows) {
    let topic = byId.get(row.topic_id);
    if (!topic) {
      topic = { id: row.topic_id, name: row.topic_name, tags: [] };
      byId.set(row.topic_id, topic);
      topics.push(topic);
    }
    if (row.tag_id !== null && row.tag_name !== null) topic.tags.push({ id: row.tag_id, name: row.tag_name });
  }
  return topics;
}

/**
 * 一次把一批条目的标签查出来，避免逐条查询。结果按标签 id 排序，页面顺序稳定。
 * item_tags 保证同一标签只出现一次，所以不需要去重。
 */
function readTagsForItems(db: DatabaseSync, itemIds: readonly number[]): Map<number, FeedTag[]> {
  const result = new Map<number, FeedTag[]>();
  if (!itemIds.length) return result;

  const placeholders = itemIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT it.item_id, t.id, t.name, t.topic_id, tp.name AS topic_name, it.keyword_id
       FROM item_tags it
       JOIN tags t ON t.id = it.tag_id
       JOIN topics tp ON tp.id = t.topic_id
       WHERE it.item_id IN (${placeholders})
       ORDER BY it.item_id, t.id`,
    )
    .all(...itemIds) as unknown as {
    item_id: number;
    id: number;
    name: string;
    topic_id: number;
    topic_name: string;
    keyword_id: number | null;
  }[];

  for (const row of rows) {
    const list = result.get(row.item_id) ?? [];
    list.push({
      id: row.id,
      name: row.name,
      topicId: row.topic_id,
      topicName: row.topic_name,
      keywordId: row.keyword_id,
    });
    result.set(row.item_id, list);
  }
  return result;
}

function toFeedItem(row: FeedRow, tags: FeedTag[]): FeedItem {
  return {
    id: row.id,
    source: row.source,
    collectionMethod: row.collection_method,
    searchTerm: row.search_term,
    collectionConditions: parseJsonObject(row.collection_conditions),
    url: row.url,
    title: row.title,
    author: row.author,
    publishedAt: row.published_at,
    summary: row.summary,
    engagement: parseJsonObject(row.engagement),
    tags,
  };
}

/** 入库时写的是 JSON 文本；历史数据或手工改库可能留下坏值，解析不了按「没有」处理。 */
function parseJsonObject(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseFilterId(value: string | undefined): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === "") return { ok: true, value: null };
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? { ok: true, value: id } : { ok: false };
}

/** 页面 loader 对坏参数按未筛选处理，接口则用它返回 400；两边共用同一份取值表。 */
export function parseEnumParam<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
): { ok: true; value: T | null } | { ok: false } {
  if (value === undefined || value === "") return { ok: true, value: null };
  return (allowed as readonly string[]).includes(value) ? { ok: true, value: value as T } : { ok: false };
}

/** 登记信息流的读取接口；页面 loader 直接调用同一组 read 函数，不绕 HTTP。 */
export function registerFeedRoutes(app: Hono, db: DatabaseSync): void {
  app.get("/api/feed", (c) => {
    const view = c.req.query("view") ?? "fresh";
    if (view !== "fresh" && view !== "liked" && view !== "rejected") {
      return c.json({ error: "invalid_query", message: "view 只能是 fresh、liked 或 rejected" }, 400);
    }

    const topicId = parseFilterId(c.req.query("topicId"));
    const tagId = parseFilterId(c.req.query("tagId"));
    if (!topicId.ok || !tagId.ok) {
      return c.json({ error: "invalid_query", message: "topicId 和 tagId 必须是正整数" }, 400);
    }
    const filter = { topicId: topicId.value, tagId: tagId.value };

    if (view === "rejected") {
      // 原因和信源只对落选列表有意义；新料和值得读收到这些参数直接忽略。
      const reason = parseEnumParam(c.req.query("reason"), REJECTION_REASONS);
      const source = parseEnumParam(c.req.query("source"), ITEM_SOURCES);
      if (!reason.ok || !source.ok) {
        return c.json({ error: "invalid_query", message: "reason 或 source 的取值不合法" }, 400);
      }
      return c.json({
        items: readRejectedFeed(db, { ...filter, reason: reason.value, source: source.value }),
        topics: readFeedTopics(db),
      });
    }

    return c.json({
      items: view === "liked" ? readLikedFeed(db, filter) : readFeed(db, filter),
      topics: readFeedTopics(db),
    });
  });

  app.get("/api/items/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: "not_found", message: "条目不存在" }, 404);
    const item = readItemDetail(db, id);
    if (!item) return c.json({ error: "not_found", message: "条目不存在" }, 404);
    return c.json({ item });
  });
}
