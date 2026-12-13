import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { readModelSettings } from "./model-settings.ts";
import {
  readModelVerdict,
  readModelVerdicts,
  storedRejectionDetail,
  type ModelJudgment,
  type ModelScreening,
} from "./model-verdict.ts";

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
  /** 归属主题：有初筛取初筛结果，否则取标签里最小的主题；都没有时为 null。 */
  topicId: number | null;
  topicName: string | null;
  /** 排序分；没有打分时为 0。 */
  score: number;
}

export interface FeedFeedback {
  verdict: "up" | "down";
  reason: string | null;
  createdAt: string;
}

/** 值得读的条目和反馈一起返回，列表页不必逐条再请求详情。 */
export interface LikedFeedItem extends FeedItem {
  /** 达标的条目可以没有反馈，排序分已经过线；只有 👍 才带反馈对象。 */
  feedback: FeedFeedback | null;
}

export interface FeedItemDetail extends FeedItem {
  content: string | null;
  transcript: string | null;
  feedback: FeedFeedback | null;
  /** blocked / disliked / out_of_range / below_threshold；未淘汰为 null。 */
  rejectionReason: string | null;
  /** 与条目当前内容哈希匹配的最近一次初筛；还没判断时为 null。 */
  screening: ModelScreening | null;
  /** 初筛主题下同内容哈希的最近一次打分。 */
  judgment: ModelJudgment | null;
  /** 初筛/打分落选（广告、没有主题或低于达标线）；模板会把原因放进 rejectionDetail。 */
  modelRejected: boolean;
  rejectionDetail: string | null;
  /** 当前达标线及本条是否达标；修改设置后立即反映在这里。 */
  threshold: { isAdMax: number; fitMin: number; actionableMin: number; passed: boolean };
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
  screening: ModelScreening | null;
  judgment: ModelJudgment | null;
  modelRejected: boolean;
  rejectionDetail: string | null;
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
  feedback_verdict: "up" | "down" | null;
  feedback_reason: string | null;
  feedback_created_at: string | null;
}

interface RejectedRow extends FeedRow {
  rejection_reason: RejectionReason | null;
}

const ITEM_COLUMNS = `i.id, i.source, i.collection_method, i.search_term, i.collection_conditions,
  i.url, i.title, i.author, i.published_at, i.summary, i.content, i.transcript, i.engagement, i.rejection_reason`;

/**
 * 最新初筛（按内容哈希匹配）是否没有通过：广告概率达到阈值、没有主题，
 * 或该初筛主题下最新一次打分低于当前达标线。占位符依次是 isAdMax、fitMin、actionableMin。
 * 只看最新一行初筛和最新一次打分，避免旧提示词版本误伤刚重判的条目。
 */
function modelRejectedExpression(): string {
  return `EXISTS (
    SELECT 1 FROM model_screenings s
    WHERE s.id = (
      SELECT s2.id FROM model_screenings s2
      WHERE s2.item_id = i.id AND s2.content_hash = i.content_hash
      ORDER BY s2.judged_at DESC, s2.id DESC
      LIMIT 1
    )
      AND (
        s.is_ad >= ? OR s.topic_id IS NULL OR EXISTS (
          SELECT 1 FROM model_judgments j
          WHERE j.item_id = i.id AND j.topic_id = s.topic_id AND j.content_hash = i.content_hash
            AND j.id = (
              SELECT j2.id FROM model_judgments j2
              WHERE j2.item_id = i.id AND j2.topic_id = s.topic_id AND j2.content_hash = i.content_hash
              ORDER BY j2.judged_at DESC, j2.id DESC
              LIMIT 1
            )
            AND (j.interest_fit < ? OR j.actionability < ?)
        )
      )
  )`;
}

/**
 * 达标 = 初筛存在且通过、有主题，并且该主题下最新打分两项都过线。
 * 占位符依次是 isAdMax、fitMin、actionableMin，和 modelRejectedExpression 一致。
 */
function thresholdPassedExpression(): string {
  return `EXISTS (
    SELECT 1 FROM model_screenings s
    WHERE s.id = (
      SELECT s2.id FROM model_screenings s2
      WHERE s2.item_id = i.id AND s2.content_hash = i.content_hash
      ORDER BY s2.judged_at DESC, s2.id DESC
      LIMIT 1
    )
      AND s.is_ad < ? AND s.topic_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM model_judgments j
        WHERE j.item_id = i.id AND j.topic_id = s.topic_id AND j.content_hash = i.content_hash
          AND j.id = (
            SELECT j2.id FROM model_judgments j2
            WHERE j2.item_id = i.id AND j2.topic_id = s.topic_id AND j2.content_hash = i.content_hash
            ORDER BY j2.judged_at DESC, j2.id DESC
            LIMIT 1
          )
          AND j.interest_fit >= ? AND j.actionability >= ?
      )
  )`;
}

/**
 * 主题归属：有初筛就认初筛结果（可能是 NULL＝都不属于，此时不退回标签）；
 * 没有初筛时取标签里最小的主题 id；公众号没有标签时退回订阅作者归属。
 * 主题筛选和列表展示共用这一条，保证同一条目不会在两个主题下各出现一次。
 */
function effectiveTopicIdExpression(): string {
  return `CASE
    WHEN EXISTS (
      SELECT 1 FROM model_screenings s_eff
      WHERE s_eff.item_id = i.id AND s_eff.content_hash = i.content_hash
    ) THEN (
      SELECT s_eff.topic_id FROM model_screenings s_eff
      WHERE s_eff.item_id = i.id AND s_eff.content_hash = i.content_hash
      ORDER BY s_eff.judged_at DESC, s_eff.id DESC
      LIMIT 1
    )
    ELSE COALESCE(
      (SELECT MIN(t_eff.topic_id) FROM item_tags it_eff JOIN tags t_eff ON t_eff.id = it_eff.tag_id WHERE it_eff.item_id = i.id),
      CASE WHEN i.source = 'wechat' THEN (
        SELECT MIN(w_eff.topic_id) FROM wechat_subscriptions w_eff WHERE w_eff.account_name = i.author
      ) END
    )
  END`;
}

/**
 * 新料只取「没有被任何筛选步骤淘汰、也还没有反馈」的条目。
 * 发布时间按 ISO 字符串比较（入库时已统一成 UTC）；未知时间排在最后，同时间用 id 倒序稳定排序。
 */
export function readFeed(db: DatabaseSync, filter: FeedFilter): FeedItem[] {
  const settings = readModelSettings(db);
  const clauses = [
    "i.rejection_reason IS NULL",
    "NOT EXISTS (SELECT 1 FROM feedback f WHERE f.item_id = i.id)",
    // 模型还在排队或处理中的条目没有初筛行，照常留在新料里；已有判断但未达标的离开新料。
    `NOT ${modelRejectedExpression()}`,
  ];
  const params: number[] = [settings.isAdMax, settings.fitMin, settings.actionableMin];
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
  const verdicts = readModelVerdicts(
    db,
    rows.map((row) => row.id),
  );
  const topics = readEffectiveTopics(db, rows, verdicts, tags);
  return rows.map((row) =>
    toFeedItem(row, tags.get(row.id) ?? [], topics.get(row.id) ?? null, verdicts.get(row.id)?.score ?? 0),
  );
}

/** 排序分降序；同分按发布时间新的在前，未知时间最后，再按 id 倒序稳定。 */
function compareWorth(a: LikedFeedItem, b: LikedFeedItem): number {
  if (b.score !== a.score) return b.score - a.score;
  const aTime = a.publishedAt ? Date.parse(a.publishedAt) : Number.NaN;
  const bTime = b.publishedAt ? Date.parse(b.publishedAt) : Number.NaN;
  const aKnown = Number.isFinite(aTime);
  const bKnown = Number.isFinite(bTime);
  if (aKnown !== bKnown) return aKnown ? -1 : 1;
  if (aKnown && bKnown && bTime !== aTime) return bTime - aTime;
  return b.id - a.id;
}

/**
 * 值得读 = (达标 OR 有 👍) 且未被屏蔽/数字筛选/👎 淘汰。
 * 排序按排序分，没有打分的 👍 条目 score=0 排在后面；反馈随条目一起返回，页面无需再查详情。
 */
export function readWorthFeed(db: DatabaseSync, filter: FeedFilter): LikedFeedItem[] {
  const settings = readModelSettings(db);
  const clauses = [
    "i.rejection_reason IS NULL",
    `(f.verdict = 'up' OR ${thresholdPassedExpression()})`,
  ];
  const params: number[] = [settings.isAdMax, settings.fitMin, settings.actionableMin];
  pushFilterClauses(clauses, params, filter);

  const rows = db
    .prepare(
      `SELECT ${ITEM_COLUMNS},
         f.verdict AS feedback_verdict, f.reason AS feedback_reason, f.created_at AS feedback_created_at
       FROM items i
       LEFT JOIN feedback f ON f.item_id = i.id
       WHERE ${clauses.join(" AND ")}`,
    )
    .all(...params) as unknown as LikedRow[];

  const tags = readTagsForItems(
    db,
    rows.map((row) => row.id),
  );
  const verdicts = readModelVerdicts(
    db,
    rows.map((row) => row.id),
  );
  const topics = readEffectiveTopics(db, rows, verdicts, tags);
  const items: LikedFeedItem[] = rows.map((row) => ({
    ...toFeedItem(row, tags.get(row.id) ?? [], topics.get(row.id) ?? null, verdicts.get(row.id)?.score ?? 0),
    feedback:
      row.feedback_verdict === "up" && row.feedback_created_at !== null
        ? { verdict: "up" as const, reason: row.feedback_reason, createdAt: row.feedback_created_at }
        : null,
  }));
  return items.sort(compareWorth);
}

/**
 * 落选列表：带 rejection_reason 的条目，加上模型未达标且没有 👍 的条目。
 * 排序和新料一致；原因、信源、主题、标签都是可选收窄条件，互不覆盖。
 */
export function readRejectedFeed(db: DatabaseSync, filter: RejectedFeedFilter): RejectedFeedItem[] {
  const settings = readModelSettings(db);
  const modelRejected = modelRejectedExpression();
  const noUpFeedback = "NOT EXISTS (SELECT 1 FROM feedback f WHERE f.item_id = i.id AND f.verdict = 'up')";
  // 模型落选不写 items.rejection_reason，所以候选集既要包含已写原因的条目，
  // 也要包含「初筛或打分未达标且没有 👍」的条目；两者都在读取时按当前设置计算。
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filter.reason === null) {
    clauses.push(`(i.rejection_reason IS NOT NULL OR (${noUpFeedback} AND ${modelRejected}))`);
    params.push(settings.isAdMax, settings.fitMin, settings.actionableMin);
  } else if (filter.reason === "below_threshold") {
    clauses.push(
      `(i.rejection_reason = 'below_threshold'
        OR (i.rejection_reason IS NULL AND ${noUpFeedback} AND ${modelRejected}))`,
    );
    params.push(settings.isAdMax, settings.fitMin, settings.actionableMin);
  } else {
    // 初筛/打分未达标的条目在列表里统一显示为 below_threshold，不会落到其它原因下。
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
  const verdicts = readModelVerdicts(
    db,
    rows.map((row) => row.id),
  );
  const topics = readEffectiveTopics(db, rows, verdicts, tags);
  const items: RejectedFeedItem[] = [];
  for (const row of rows) {
    const verdict = verdicts.get(row.id) ?? {
      screening: null,
      judgment: null,
      thresholdPassed: false,
      modelRejected: false,
      rejectionDetail: null,
      score: 0,
    };
    const rejectionReason = row.rejection_reason ?? (verdict.modelRejected ? ("below_threshold" as const) : null);
    if (rejectionReason === null) continue;
    if (filter.reason !== null && rejectionReason !== filter.reason) continue;
    items.push({
      ...toFeedItem(row, tags.get(row.id) ?? [], topics.get(row.id) ?? null, verdict.score),
      rejectionReason,
      screening: verdict.screening,
      judgment: verdict.judgment,
      modelRejected: verdict.modelRejected,
      // 有明确写入的原因时，屏蔽、超出范围、点过 👎 的中文优先于模型原因。
      rejectionDetail: storedRejectionDetail(row.rejection_reason) ?? verdict.rejectionDetail,
    });
  }
  return items;
}

/** 主题/标签筛选对新料和值得读含义相同；抽出来避免两个视图的条件渐渐分叉。 */
function pushFilterClauses(clauses: string[], params: (string | number)[], filter: FeedFilter): void {
  if (filter.topicId !== null) {
    // 归属只看一个主题：有初筛按初筛，否则按标签里最小的主题 id；
    // 用等值而不是 EXISTS，多主题条目才不会在两个主题筛选下都出现。
    clauses.push(`(${effectiveTopicIdExpression()}) = ?`);
    params.push(filter.topicId);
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
  const verdict = readModelVerdict(db, id);
  // 模型落选只在读取时合成 below_threshold；有 👍 的条目明确不算落选，不合成原因。
  const modelRejectionCounts = verdict.modelRejected && feedback?.verdict !== "up";
  const topic = readEffectiveTopics(db, [row], new Map([[id, verdict]]), new Map([[id, tags]])).get(id) ?? null;
  const settings = readModelSettings(db);

  return {
    ...toFeedItem(row, tags, topic, verdict.score),
    content: row.content,
    transcript: row.transcript,
    feedback: feedback
      ? { verdict: feedback.verdict, reason: feedback.reason, createdAt: feedback.created_at }
      : null,
    rejectionReason: row.rejection_reason ?? (modelRejectionCounts ? "below_threshold" : null),
    screening: verdict.screening,
    judgment: verdict.judgment,
    modelRejected: verdict.modelRejected,
    rejectionDetail:
      storedRejectionDetail(row.rejection_reason) ?? (modelRejectionCounts ? verdict.rejectionDetail : null),
    threshold: {
      isAdMax: settings.isAdMax,
      fitMin: settings.fitMin,
      actionableMin: settings.actionableMin,
      passed: verdict.thresholdPassed,
    },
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

interface TopicRef {
  id: number;
  name: string;
}

/**
 * 公众号没有标签时，按订阅作者归到订阅配置里最小的主题 id；
 * 和主题筛选 SQL 的 MIN(w.topic_id) 保持同一口径。
 */
function readWechatTopicFallback(
  db: DatabaseSync,
  rows: readonly FeedRow[],
  verdicts: ReadonlyMap<number, { screening: ModelScreening | null }>,
  tags: ReadonlyMap<number, FeedTag[]>,
): Map<string, TopicRef> {
  const authors = new Set<string>();
  for (const row of rows) {
    if (row.source !== "wechat" || row.author === null) continue;
    if (verdicts.get(row.id)?.screening) continue;
    if ((tags.get(row.id)?.length ?? 0) > 0) continue;
    authors.add(row.author);
  }
  if (!authors.size) return new Map();
  const names = [...authors];
  const placeholders = names.map(() => "?").join(", ");
  const found = db
    .prepare(
      `SELECT w.account_name, tp.id, tp.name
       FROM wechat_subscriptions w
       JOIN topics tp ON tp.id = w.topic_id
       WHERE w.account_name IN (${placeholders})
         AND w.topic_id = (
           SELECT MIN(w2.topic_id) FROM wechat_subscriptions w2 WHERE w2.account_name = w.account_name
         )`,
    )
    .all(...names) as unknown as { account_name: string; id: number; name: string }[];
  return new Map(found.map((row) => [row.account_name, { id: row.id, name: row.name }]));
}

/**
 * 每个条目的归属主题：初筛结果优先（初筛说“都不属于”就保持 NULL），
 * 没有初筛才退回标签里最小的主题，公众号再退回订阅作者。
 */
function readEffectiveTopics(
  db: DatabaseSync,
  rows: readonly FeedRow[],
  verdicts: ReadonlyMap<number, { screening: ModelScreening | null }>,
  tags: ReadonlyMap<number, FeedTag[]>,
): Map<number, TopicRef | null> {
  const result = new Map<number, TopicRef | null>();
  const wechat = readWechatTopicFallback(db, rows, verdicts, tags);
  for (const row of rows) {
    const screening = verdicts.get(row.id)?.screening ?? null;
    if (screening !== null) {
      result.set(row.id, screening.topicId === null ? null : { id: screening.topicId, name: screening.topicName ?? "" });
      continue;
    }
    const itemTags = tags.get(row.id) ?? [];
    if (itemTags.length) {
      const minTopicId = Math.min(...itemTags.map((tag) => tag.topicId));
      const topicTag = itemTags.find((tag) => tag.topicId === minTopicId);
      result.set(row.id, topicTag ? { id: topicTag.topicId, name: topicTag.topicName } : null);
      continue;
    }
    result.set(row.id, (row.source === "wechat" && row.author ? wechat.get(row.author) : null) ?? null);
  }
  return result;
}

function toFeedItem(row: FeedRow, tags: FeedTag[], topic: TopicRef | null, score: number): FeedItem {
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
    topicId: topic?.id ?? null,
    topicName: topic?.name ?? null,
    score,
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
      items: view === "liked" ? readWorthFeed(db, filter) : readFeed(db, filter),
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
