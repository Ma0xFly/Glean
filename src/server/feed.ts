import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { readModelSettings } from "./model-settings.ts";
import {
  readModelVerdict,
  readModelVerdicts,
  storedRejectionDetail,
  type ModelJudgment,
  type ModelScreening,
  type ModelVerdict,
} from "./model-verdict.ts";

/** 信源和采集方式的取值由入库接口约束，这里保留原始字符串，展示层负责中文名。 */
export const ITEM_SOURCES = ["bilibili", "x", "wechat", "manual"] as const;
export type ItemSource = (typeof ITEM_SOURCES)[number];
export type CollectionMethod = "keyword" | "account" | "manual";

/** 落选原因的取值和 items.rejection_reason 的 CHECK 约束保持一致。 */
export const REJECTION_REASONS = ["blocked", "out_of_range", "disliked", "below_threshold"] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

/** 搜索词上限：手改 URL 再长也只截到这里，避免构造超长 LIKE 模式拖慢查询。 */
export const SEARCH_QUERY_MAX_LENGTH = 100;

/** 页面和接口共用：去掉首尾空白，空串表示不筛；超长截断而不是报错，坏链接不该把页面变成 500。 */
export function normalizeSearchQuery(value: string | null | undefined): string {
  return (value ?? "").trim().slice(0, SEARCH_QUERY_MAX_LENGTH);
}

export interface FeedTag {
  id: number;
  name: string;
  topicId: number;
  topicName: string;
  /** 这条关联是经哪个关键词找到的；同一条目在其它标签下为 null。 */
  keywordId: number | null;
}

/**
 * 列表卡片字段：列表接口和四个列表 loader 只返回这些，summary、采集条件、模型判断
 * 都留在 FeedItemDetail，避免把几百 KB 的详情字段在每次翻页时重复传一遍。
 */
export interface FeedItem {
  id: number;
  url: string;
  source: ItemSource;
  author: string | null;
  publishedAt: string | null;
  /** 第一次进库的时间；列表按它的北京日历日分组，与原文发布时间无关。 */
  firstSeenAt: string;
  title: string;
  /** 当前内容哈希对应的中文推荐理由；还没生成或内容更新后为 null。 */
  recommendation: string | null;
  /** 会不会生成推荐理由：等于「会进打分」——没被条目层淘汰，且还没初筛或初筛通过。 */
  recommendable: boolean;
  engagement: Record<string, unknown> | null;
  tags: FeedTag[];
  /** 归属主题：有初筛取初筛结果，否则取标签里最小的主题；都没有时为 null。 */
  topicId: number | null;
  topicName: string | null;
  /** 排序分（0–1）；还没有打分（没有 judgment）时为 null，卡片据此隐藏分数。 */
  score: number | null;
  /** 是否在稍后读里收藏；与反馈、落选规则无关。 */
  bookmarked: boolean;
  /** 点过标题外链或进过详情页；只用于展示区分，不影响筛选和排序。 */
  read: boolean;
}

export interface FeedFeedback {
  verdict: "up" | "down";
  reason: string | null;
  createdAt: string;
}

/** 精选（原「值得读」，代码内部沿用 worth 命名）的条目和反馈一起返回，列表页不必逐条再请求详情。 */
export interface LikedFeedItem extends FeedItem {
  /** 达标的条目可以没有反馈，排序分已经过线；只有 👍 才带反馈对象。 */
  feedback: FeedFeedback | null;
}

export interface FeedItemDetail extends FeedItem {
  collectionMethod: CollectionMethod;
  searchTerm: string | null;
  collectionConditions: Record<string, unknown> | null;
  summary: string | null;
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
  /** 搜索词：只匹配标题和简介，空串等于不筛；和主题、标签取交集。 */
  q?: string;
}

/** 落选列表在信息流筛选之外再按原因和信源收窄。 */
export interface RejectedFeedFilter extends FeedFilter {
  reason: RejectionReason | null;
  source: ItemSource | null;
}

export interface RejectedFeedItem extends FeedItem {
  rejectionReason: RejectionReason;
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
  first_seen_at: string;
  summary: string | null;
  content: string | null;
  transcript: string | null;
  engagement: string | null;
  rejection_reason: string | null;
  bookmarked: number;
  read: number;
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
  i.url, i.title, i.author, i.published_at, i.first_seen_at, i.summary, i.content, i.transcript, i.engagement, i.rejection_reason,
  EXISTS (SELECT 1 FROM bookmarks b WHERE b.item_id = i.id) AS bookmarked,
  EXISTS (SELECT 1 FROM item_reads r WHERE r.item_id = i.id) AS read`;

/**
 * 情报、落选和稍后读共用：北京采集日期倒序 → 组内采集时间倒序 → id 倒序。
 * 同一批入库的 first_seen_at 只差毫秒甚至相同，用 id 倒序保证同批顺序稳定。
 */
const LIST_ORDER_BY = `date(i.first_seen_at, '+8 hours') DESC,
  i.first_seen_at DESC, i.id DESC`;

/** 列表默认一页 30 条；上限 100 防止一次手改 URL 拉回全库。 */
export const DEFAULT_FEED_LIMIT = 30;
export const MAX_FEED_LIMIT = 100;

export interface FeedPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface FeedPageOptions {
  limit?: number;
  cursor?: string | null;
}

/** 游标是服务端生成的配对值，解不开就按坏参数返回 400，不能悄悄退回第一页。 */
export class InvalidFeedCursorError extends Error {
  constructor() {
    super("cursor 不合法");
    this.name = "InvalidFeedCursorError";
  }
}

interface ListCursor {
  kind: "list";
  firstSeenAt: string;
  id: number;
}

/**
 * 精选按 (北京采集日, 排序分, 发布时间, id) 排序，游标必须保存完整元组；
 * 只存 id 的话条目分数或门槛变化后翻页会重复或漏条。
 */
interface WorthCursor {
  kind: "worth";
  day: string;
  score: number;
  publishedAt: number | null;
  id: number;
}

function encodeCursor(cursor: ListCursor | WorthCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(raw: string): ListCursor | WorthCursor | null {
  if (raw.length === 0 || raw.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const value = parsed as Record<string, unknown>;
  if (value.kind === "list") {
    if (typeof value.firstSeenAt !== "string" || value.firstSeenAt === "") return null;
    if (typeof value.id !== "number" || !Number.isInteger(value.id) || value.id <= 0) return null;
    return { kind: "list", firstSeenAt: value.firstSeenAt, id: value.id };
  }
  if (value.kind === "worth") {
    if (typeof value.day !== "string") return null;
    if (typeof value.score !== "number" || !Number.isFinite(value.score)) return null;
    if (
      value.publishedAt !== null &&
      (typeof value.publishedAt !== "number" || !Number.isFinite(value.publishedAt))
    ) {
      return null;
    }
    if (typeof value.id !== "number" || !Number.isInteger(value.id) || value.id <= 0) return null;
    return {
      kind: "worth",
      day: value.day,
      score: value.score,
      publishedAt: value.publishedAt as number | null,
      id: value.id,
    };
  }
  return null;
}

function parseListCursor(raw: string | null | undefined): ListCursor | null {
  if (raw === null || raw === undefined) return null;
  const cursor = decodeCursor(raw);
  if (!cursor || cursor.kind !== "list") throw new InvalidFeedCursorError();
  return cursor;
}

function parseWorthCursor(raw: string | null | undefined): WorthCursor | null {
  if (raw === null || raw === undefined) return null;
  const cursor = decodeCursor(raw);
  if (!cursor || cursor.kind !== "worth") throw new InvalidFeedCursorError();
  return cursor;
}

/** 与 LIST_ORDER_BY 同序：日期是 first_seen_at 的单调函数，按 (first_seen_at, id) 继续即不重不漏。 */
function pushListCursorClause(
  clauses: string[],
  params: (string | number)[],
  cursor: ListCursor | null,
): void {
  if (!cursor) return;
  clauses.push("(i.first_seen_at < ? OR (i.first_seen_at = ? AND i.id < ?))");
  params.push(cursor.firstSeenAt, cursor.firstSeenAt, cursor.id);
}

function listCursorFor(item: FeedItem): string {
  return encodeCursor({ kind: "list", firstSeenAt: item.firstSeenAt, id: item.id });
}

/** 情报、稍后读和落选共用同一游标：先做完 JS 侧过滤再截页，末页 nextCursor 才准确。 */
function sliceListPage<Item extends FeedItem>(matching: readonly Item[], limit: number): FeedPage<Item> {
  const items = matching.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: matching.length > limit && last ? listCursorFor(last) : null };
}

function pageLimit(options: FeedPageOptions): number {
  const raw = options.limit ?? DEFAULT_FEED_LIMIT;
  return Math.min(MAX_FEED_LIMIT, Math.max(1, Math.trunc(raw)));
}

/** 归属主题是否命中筛选；没有归属时不命中任何具体主题。 */
function matchesTopic(topic: { id: number } | null | undefined, topicId: number | null): boolean {
  return topicId === null || topic?.id === topicId;
}

/** 情报、稍后读和落选共用同一条查询与上下文加载路径，避免三处 SQL 和上下文构造漂移。 */
function selectFeedRows<T extends FeedRow>(
  db: DatabaseSync,
  clauses: readonly string[],
  params: readonly (string | number)[],
): { rows: T[]; context: FeedRowContext } {
  const rows = db
    .prepare(
      `SELECT ${ITEM_COLUMNS}
       FROM items i
       WHERE ${clauses.join(" AND ")}
       ORDER BY ${LIST_ORDER_BY}`,
    )
    .all(...params) as unknown as T[];
  return { rows, context: readFeedRowContext(db, rows) };
}

interface FeedRowContext {
  tags: Map<number, FeedTag[]>;
  verdicts: Map<number, ModelVerdict>;
  recommendations: Map<number, string>;
  topics: Map<number, TopicRef | null>;
}

/** 四个列表读取共用：一次查齐标签、模型判断、推荐理由和归属主题。 */
function readFeedRowContext(db: DatabaseSync, rows: readonly FeedRow[]): FeedRowContext {
  const itemIds = rows.map((row) => row.id);
  const tags = readTagsForItems(db, itemIds);
  const verdicts = readModelVerdicts(db, itemIds);
  const recommendations = readRecommendations(db, itemIds);
  const topics = readEffectiveTopics(db, rows, verdicts, tags);
  return { tags, verdicts, recommendations, topics };
}

function feedItemFromContext(row: FeedRow, context: FeedRowContext): FeedItem {
  const verdict = context.verdicts.get(row.id);
  return toFeedItem(
    row,
    context.tags.get(row.id) ?? [],
    context.topics.get(row.id) ?? null,
    verdict?.score ?? null,
    context.recommendations.get(row.id) ?? null,
    isRecommendable(row, verdict),
  );
}

/**
 * 情报只取「没有被淘汰、也还没有反馈」的条目。
 * 模型落选在读取后按当前设置判断，不在 SQL 里重复一份判定逻辑。
 * 先按北京采集日期倒序分组，组内按采集时间倒序，新采的排最前；同一时刻用 id 倒序稳定排序。
 */
export function readFeed(
  db: DatabaseSync,
  filter: FeedFilter,
  options: FeedPageOptions = {},
): FeedPage<FeedItem> {
  const limit = pageLimit(options);
  const cursor = parseListCursor(options.cursor);
  const clauses = [
    "i.rejection_reason IS NULL",
    "NOT EXISTS (SELECT 1 FROM feedback f WHERE f.item_id = i.id)",
  ];
  const params: (string | number)[] = [];
  pushFilterClauses(clauses, params, filter);
  pushListCursorClause(clauses, params, cursor);

  const { rows, context } = selectFeedRows<FeedRow>(db, clauses, params);
  // 模型落选和主题归属在读取后判定；先过滤再截页，避免被过滤掉的条目占掉一页名额。
  const matching = rows
    .filter((row) => !(context.verdicts.get(row.id)?.modelRejected ?? false))
    .filter((row) => matchesTopic(context.topics.get(row.id), filter.topicId))
    .map((row) => feedItemFromContext(row, context));
  return sliceListPage(matching, limit);
}

/** 北京日历日键（UTC+8，无夏令时）；与 SQLite date(first_seen_at, '+8 hours') 同一口径。 */
function beijingDayKey(iso: string): string {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) return "";
  return new Date(timestamp + 8 * 3_600_000).toISOString().slice(0, 10);
}

function publishedTimestamp(iso: string | null): number | null {
  if (!iso) return null;
  const timestamp = Date.parse(iso);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function worthCursorFor(item: FeedItem): WorthCursor {
  return {
    kind: "worth",
    day: beijingDayKey(item.firstSeenAt),
    // 没有打分的条目按 0 参与排序，排在所有正分条目后面；和改动前 score=0 的顺序一致。
    score: item.score ?? 0,
    publishedAt: publishedTimestamp(item.publishedAt),
    id: item.id,
  };
}

/** 采集日期倒序 → 组内排序分降序 → 发布时间倒序（未知最后）→ id 倒序。 */
function compareWorthKeys(a: WorthCursor, b: WorthCursor): number {
  // 同一采集日必须连续，前端才能直接按天切段；日期相同才轮到组内排序。
  if (a.day !== b.day) return a.day < b.day ? 1 : -1;
  if (b.score !== a.score) return b.score - a.score;
  if (a.publishedAt !== b.publishedAt) {
    if (a.publishedAt === null) return 1;
    if (b.publishedAt === null) return -1;
    return b.publishedAt - a.publishedAt;
  }
  return b.id - a.id;
}

function compareWorth(a: LikedFeedItem, b: LikedFeedItem): number {
  return compareWorthKeys(worthCursorFor(a), worthCursorFor(b));
}

/**
 * 稍后读：只取收藏过的条目，不受淘汰原因、反馈和模型判断影响。
 * 排序与情报一致（北京采集日期倒序、组内采集时间倒序），页面才能直接复用 DayList 按天切段。
 * 主题、标签和搜索词筛选与情报共用同一套规则；网页 /saved 不传筛选时保持全部收藏。
 */
export function readSavedFeed(
  db: DatabaseSync,
  filter: FeedFilter = { topicId: null, tagId: null },
  options: FeedPageOptions = {},
): FeedPage<FeedItem> {
  const limit = pageLimit(options);
  const cursor = parseListCursor(options.cursor);
  const clauses = ["EXISTS (SELECT 1 FROM bookmarks b WHERE b.item_id = i.id)"];
  const params: (string | number)[] = [];
  pushFilterClauses(clauses, params, filter);
  pushListCursorClause(clauses, params, cursor);

  const { rows, context } = selectFeedRows<FeedRow>(db, clauses, params);
  const matching = rows
    .filter((row) => matchesTopic(context.topics.get(row.id), filter.topicId))
    .map((row) => feedItemFromContext(row, context));
  return sliceListPage(matching, limit);
}

/**
 * 精选（原「值得读」）= 未被屏蔽/数字筛选/👎 淘汰，且（排序分百分制整数 ≥ 门槛 或 有 👍）。
 * 门槛在读取时按当前设置计算，改了立即生效，不重新调用模型；👍 的条目即使分不够也留在精选。
 * 先按北京采集日期倒序分组，组内按排序分降序；没有打分的 👍 条目 score 为 null、按 0 排在后面。
 * 反馈随条目一起返回，页面无需再查详情。
 */
export function readWorthFeed(
  db: DatabaseSync,
  filter: FeedFilter,
  options: FeedPageOptions = {},
): FeedPage<LikedFeedItem> {
  const limit = pageLimit(options);
  const cursor = parseWorthCursor(options.cursor);
  const settings = readModelSettings(db);
  const clauses = ["i.rejection_reason IS NULL"];
  const params: (string | number)[] = [];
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

  const context = readFeedRowContext(db, rows);
  const items: LikedFeedItem[] = [];
  for (const row of rows) {
    const verdict = context.verdicts.get(row.id);
    const feedbackUp = row.feedback_verdict === "up";
    if (!feedbackUp) {
      // 模型落选（广告、无主题或低于达标线）的条目留在落选列表，不能再同时进精选。
      if (verdict?.modelRejected ?? false) continue;
      const score = verdict?.score ?? null;
      // 与卡片展示同一口径：没有打分不算达标，即使门槛设成 0 也不能进。
      if (score === null || Math.round(score * 100) < settings.pickMinScore) continue;
    }
    if (!matchesTopic(context.topics.get(row.id), filter.topicId)) continue;
    items.push({
      ...feedItemFromContext(row, context),
      feedback:
        feedbackUp && row.feedback_created_at !== null
          ? { verdict: "up" as const, reason: row.feedback_reason, createdAt: row.feedback_created_at }
          : null,
    });
  }
  const sorted = items.sort(compareWorth);
  // 游标按排序元组比较而不是按 id 找位置：条目在翻页间隔里被反馈移出或分数变化也不会错位。
  const remaining = cursor
    ? sorted.filter((item) => compareWorthKeys(worthCursorFor(item), cursor) > 0)
    : sorted;
  const page = remaining.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page,
    nextCursor:
      remaining.length > limit && last ? encodeCursor(worthCursorFor(last)) : null,
  };
}

/**
 * 落选列表：带 rejection_reason 的条目，加上模型未达标且没有 👍 的条目。
 * 排序和情报一致；原因、信源、主题、标签都是可选收窄条件，互不覆盖。
 */
export function readRejectedFeed(
  db: DatabaseSync,
  filter: RejectedFeedFilter,
  options: FeedPageOptions = {},
): FeedPage<RejectedFeedItem> {
  const limit = pageLimit(options);
  const cursor = parseListCursor(options.cursor);
  const noUpFeedback = "NOT EXISTS (SELECT 1 FROM feedback f WHERE f.item_id = i.id AND f.verdict = 'up')";
  // 模型落选不写 items.rejection_reason，所以候选集既要包含已写原因的条目，
  // 也要包含「没有 👍、可能被模型判为未达标」的条目；模型部分在读取后统一判定。
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filter.reason === null) {
    clauses.push(`(i.rejection_reason IS NOT NULL OR (i.rejection_reason IS NULL AND ${noUpFeedback}))`);
  } else if (filter.reason === "below_threshold") {
    clauses.push(
      `(i.rejection_reason = 'below_threshold'
        OR (i.rejection_reason IS NULL AND ${noUpFeedback}))`,
    );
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
  pushListCursorClause(clauses, params, cursor);

  const { rows, context } = selectFeedRows<RejectedRow>(db, clauses, params);
  const items: RejectedFeedItem[] = [];
  for (const row of rows) {
    const verdict = context.verdicts.get(row.id);
    const modelRejected = verdict?.modelRejected ?? false;
    const rejectionReason = row.rejection_reason ?? (modelRejected ? ("below_threshold" as const) : null);
    if (rejectionReason === null) continue;
    if (filter.reason !== null && rejectionReason !== filter.reason) continue;
    if (!matchesTopic(context.topics.get(row.id), filter.topicId)) continue;
    items.push({
      ...feedItemFromContext(row, context),
      rejectionReason,
      // 有明确写入的原因时，屏蔽、超出范围、点过 👎 的中文优先于模型原因。
      rejectionDetail: storedRejectionDetail(row.rejection_reason) ?? verdict?.rejectionDetail ?? null,
    });
  }
  return sliceListPage(items, limit);
}

/** LIKE 把 % 和 _ 当通配符；连反斜杠一起转义，用户输入才能按字面匹配。 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/**
 * 标签和搜索词在 SQL 里收窄；主题归属要先 readEffectiveTopics 再按单个主题等值过滤，
 * 这样多主题条目不会在两个主题筛选下都出现。
 */
function pushFilterClauses(clauses: string[], params: (string | number)[], filter: FeedFilter): void {
  if (filter.tagId !== null) {
    clauses.push("EXISTS (SELECT 1 FROM item_tags it WHERE it.item_id = i.id AND it.tag_id = ?)");
    params.push(filter.tagId);
  }
  const q = normalizeSearchQuery(filter.q);
  if (q !== "") {
    // 只搜标题和简介：正文长且不稳定，几百条数据用 LIKE 全表扫已经够快，不值得为它加 FTS。
    // COLLATE NOCASE 让英文大小写不敏感；中文没有大小写，行为不变。
    const pattern = `%${escapeLike(q)}%`;
    clauses.push(`(i.title COLLATE NOCASE LIKE ? ESCAPE '\\' OR i.summary COLLATE NOCASE LIKE ? ESCAPE '\\')`);
    params.push(pattern, pattern);
  }
}

/** 详情页按编号取任意状态下的条目；是否进入情报由列表查询负责。 */
export function readItemDetail(db: DatabaseSync, id: number): FeedItemDetail | null {
  const row = db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i WHERE i.id = ?`).get(id) as unknown as FeedRow | undefined;
  if (!row) return null;

  const tags = readTagsForItems(db, [id]).get(id) ?? [];
  const feedback = db
    .prepare("SELECT verdict, reason, created_at FROM feedback WHERE item_id = ?")
    .get(id) as unknown as FeedbackRow | undefined;
  const verdict = readModelVerdict(db, id);
  // 模型落选只在读取时合成 below_threshold；有 👍 的条目明确不算落选，不合成原因。
  const modelRejectionApplies = verdict.modelRejected && feedback?.verdict !== "up";
  const topic = readEffectiveTopics(db, [row], new Map([[id, verdict]]), new Map([[id, tags]])).get(id) ?? null;
  const settings = readModelSettings(db);

  return {
    ...toFeedItem(
      row,
      tags,
      topic,
      verdict.score,
      readRecommendations(db, [id]).get(id) ?? null,
      isRecommendable(row, verdict),
    ),
    collectionMethod: row.collection_method,
    searchTerm: row.search_term,
    collectionConditions: parseJsonObject(row.collection_conditions),
    summary: row.summary,
    content: row.content,
    transcript: row.transcript,
    feedback: feedback
      ? { verdict: feedback.verdict, reason: feedback.reason, createdAt: feedback.created_at }
      : null,
    rejectionReason: row.rejection_reason ?? (modelRejectionApplies ? "below_threshold" : null),
    screening: verdict.screening,
    judgment: verdict.judgment,
    modelRejected: verdict.modelRejected,
    rejectionDetail:
      storedRejectionDetail(row.rejection_reason) ?? (modelRejectionApplies ? verdict.rejectionDetail : null),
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
 * 列表展示和主题筛选共用这一份归属结果。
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
 * 每个条目的归属主题：线上初筛结果优先（初筛说“都不属于”就保持 NULL），
 * 没有初筛才退回标签里最小的主题，公众号再退回订阅作者。
 * 列表展示和主题筛选都读这份结果，避免同一条目在两个主题下各出现一次。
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

/**
 * 一次取一批条目的推荐理由，避免逐条查询；只认当前 content_hash——
 * 内容更新后旧理由不展示，等 runner 生成新的一行。
 */
function readRecommendations(db: DatabaseSync, itemIds: readonly number[]): Map<number, string> {
  const result = new Map<number, string>();
  if (!itemIds.length) return result;

  const placeholders = itemIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT r.item_id, r.recommendation
       FROM item_recommendations r
       JOIN items i ON i.id = r.item_id AND i.content_hash = r.content_hash
       WHERE r.item_id IN (${placeholders})
       ORDER BY r.item_id, r.id DESC`,
    )
    .all(...itemIds) as unknown as { item_id: number; recommendation: string }[];
  // 同一内容可能有多行（换过提示词或模型）；列表只展示最新的一行。
  for (const row of rows) {
    if (!result.has(row.item_id)) result.set(row.item_id, row.recommendation);
  }
  return result;
}

/**
 * 推荐理由在打分调用里一起生成，所以「会不会有推荐理由」等同于「会不会进打分」：
 * 没被条目层淘汰，且还没初筛或初筛已通过。初筛门槛读 ModelVerdict，不在 feed 里另写一份；
 * 被初筛挡掉的条目永远不会有理由，前端不该显示「正在生成」。
 */
function isRecommendable(row: FeedRow, verdict: ModelVerdict | undefined): boolean {
  if (row.rejection_reason !== null) return false;
  if (!verdict || verdict.screening === null) return true;
  return verdict.screeningPassed;
}

function toFeedItem(
  row: FeedRow,
  tags: FeedTag[],
  topic: TopicRef | null,
  score: number | null,
  recommendation: string | null,
  recommendable: boolean,
): FeedItem {
  return {
    id: row.id,
    url: row.url,
    source: row.source,
    author: row.author,
    publishedAt: row.published_at,
    firstSeenAt: row.first_seen_at,
    title: row.title,
    recommendation,
    recommendable,
    engagement: parseJsonObject(row.engagement),
    tags,
    topicId: topic?.id ?? null,
    topicName: topic?.name ?? null,
    score,
    bookmarked: Boolean(row.bookmarked),
    read: Boolean(row.read),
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

function parseFeedLimit(raw: string | undefined): { ok: true; value: number } | { ok: false } {
  if (raw === undefined) return { ok: true, value: DEFAULT_FEED_LIMIT };
  if (!/^\d+$/.test(raw)) return { ok: false };
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_FEED_LIMIT) return { ok: false };
  return { ok: true, value };
}

/** 登记信息流的读取接口；页面 loader 直接调用同一组 read 函数，不绕 HTTP。 */
export function registerFeedRoutes(app: Hono, db: DatabaseSync): void {
  app.get("/api/feed", (c) => {
    const view = c.req.query("view") ?? "fresh";
    if (view !== "fresh" && view !== "liked" && view !== "rejected" && view !== "saved") {
      return c.json({ error: "invalid_query", message: "view 只能是 fresh、liked、rejected 或 saved" }, 400);
    }

    const topicId = parseFilterId(c.req.query("topicId"));
    const tagId = parseFilterId(c.req.query("tagId"));
    if (!topicId.ok || !tagId.ok) {
      return c.json({ error: "invalid_query", message: "topicId 和 tagId 必须是正整数" }, 400);
    }
    const limit = parseFeedLimit(c.req.query("limit"));
    if (!limit.ok) {
      return c.json({ error: "invalid_query", message: "limit 必须是 1 到 100 的整数" }, 400);
    }
    // 搜索词和页面 loader 用同一份归一化：去空白、超长截断，空串等于不筛。
    const q = normalizeSearchQuery(c.req.query("q"));
    const filter = { topicId: topicId.value, tagId: tagId.value, q };
    const page = { limit: limit.value, cursor: c.req.query("cursor") ?? null };

    try {
      if (view === "rejected") {
        // 原因和信源只对落选列表有意义；情报、精选和稍后读收到这些参数直接忽略。
        const reason = parseEnumParam(c.req.query("reason"), REJECTION_REASONS);
        const source = parseEnumParam(c.req.query("source"), ITEM_SOURCES);
        if (!reason.ok || !source.ok) {
          return c.json({ error: "invalid_query", message: "reason 或 source 的取值不合法" }, 400);
        }
        const result = readRejectedFeed(db, { ...filter, reason: reason.value, source: source.value }, page);
        return c.json({ ...result, topics: readFeedTopics(db) });
      }

      if (view === "saved") {
        const result = readSavedFeed(db, filter, page);
        return c.json({ ...result, topics: readFeedTopics(db) });
      }

      const result =
        view === "liked" ? readWorthFeed(db, filter, page) : readFeed(db, filter, page);
      return c.json({ ...result, topics: readFeedTopics(db) });
    } catch (error) {
      if (error instanceof InvalidFeedCursorError) {
        return c.json({ error: "invalid_query", message: "cursor 不合法" }, 400);
      }
      throw error;
    }
  });

  app.get("/api/items/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: "not_found", message: "条目不存在" }, 404);
    const item = readItemDetail(db, id);
    if (!item) return c.json({ error: "not_found", message: "条目不存在" }, 404);
    return c.json({ item });
  });
}
