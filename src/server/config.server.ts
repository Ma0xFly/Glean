import type { DatabaseSync } from "node:sqlite";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { badRequest, readJsonBody } from "./http.ts";
import { recomputeAllItems } from "./rules.ts";

/** 业务规则错误：带 HTTP 状态码，JSON 接口和页面 action 用同一套提示。 */
export class ConfigError extends Error {
  readonly status: 400 | 404 | 409;

  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = "ConfigError";
    this.status = status;
  }
}

const SOURCES = ["bilibili", "x"] as const;

const idSchema = z.number().int({ error: "id 必须是整数" }).positive({ error: "id 必须是正整数" });

const topicCreateSchema = z.object({
  name: z.string().trim().min(1, "主题名称不能为空").max(100, "主题名称最长 100 个字"),
  interestProfile: z.string().max(20_000, "兴趣画像最长 20000 个字").optional(),
});

const topicUpdateSchema = z.object({
  name: z.string().trim().min(1, "主题名称不能为空").max(100, "主题名称最长 100 个字").optional(),
  interestProfile: z.string().max(20_000, "兴趣画像最长 20000 个字").optional(),
});

/** 定时任务写画像只接受这段文本：去首尾空白后 1–2000 字，空画像和超长正文都不进提示词。 */
const topicProfileSchema = z.object({
  interestProfile: z
    .string({ error: "兴趣画像必须是字符串" })
    .trim()
    .min(1, "兴趣画像不能为空")
    .max(2_000, "兴趣画像最长 2000 个字"),
});

const tagCreateSchema = z.object({
  topicId: idSchema,
  name: z.string().trim().min(1, "标签名称不能为空").max(100, "标签名称最长 100 个字"),
});

const tagUpdateSchema = z.object({
  name: z.string().trim().min(1, "标签名称不能为空").max(100, "标签名称最长 100 个字").optional(),
  enabled: z.boolean().optional(),
});

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "日期不存在");

// 可空表示「不设」：B站 的三个采集条件有默认值，X 的条件允许清空。
const bilibiliOrderSchema = z.enum(["favorite", "comment", "like", "latest"], {
  error: "排序只能是 favorite、comment、like 或 latest",
});
const windowDaysSchema = z.number().int({ error: "时间范围必须是整数天" }).min(1, "时间范围至少 1 天").max(3650, "时间范围最多 3650 天");
const fetchLimitSchema = z.number().int({ error: "取数条数必须是整数" }).min(1, "取数条数至少 1 条").max(500, "取数条数最多 500 条");
const xMinLikesSchema = z.number().int({ error: "点赞下限必须是整数" }).min(0, "点赞下限不能为负");
const xSinceDateSchema = isoDateSchema;

const keywordCreateSchema = z.object({
  tagId: idSchema,
  source: z.enum(SOURCES, { error: "信源只能是 bilibili 或 x" }),
  searchTerm: z.string().trim().min(1, "搜索词不能为空").max(200, "搜索词最长 200 个字"),
  bilibiliOrder: bilibiliOrderSchema.nullish(),
  windowDays: windowDaysSchema.nullish(),
  fetchLimit: fetchLimitSchema.nullish(),
  xMinLikes: xMinLikesSchema.nullish(),
  xSinceDate: xSinceDateSchema.nullish(),
});

const keywordUpdateSchema = z.object({
  searchTerm: z.string().trim().min(1, "搜索词不能为空").max(200, "搜索词最长 200 个字").optional(),
  enabled: z.boolean().optional(),
  bilibiliOrder: bilibiliOrderSchema.nullish(),
  windowDays: windowDaysSchema.nullish(),
  fetchLimit: fetchLimitSchema.nullish(),
  xMinLikes: xMinLikesSchema.nullish(),
  xSinceDate: xSinceDateSchema.nullish(),
});

const limitSchema = z
  .object({
    tagId: idSchema,
    source: z.enum(["bilibili", "x", "wechat", "manual"] as const, {
      error: "信源只能是 bilibili、x、wechat 或 manual",
    }),
    minValue: z.number().int({ error: "下限必须是整数" }).min(0, "下限不能为负").nullish(),
    maxValue: z.number().int({ error: "上限必须是整数" }).min(0, "上限不能为负").nullish(),
  })
  .refine((value) => value.minValue == null || value.maxValue == null || value.minValue <= value.maxValue, {
    message: "下限不能大于上限",
  });

const wechatCreateSchema = z.object({
  topicId: idSchema,
  accountName: z.string().trim().min(1, "公众号名称不能为空").max(100, "公众号名称最长 100 个字"),
  accountId: z.string().trim().max(200, "公众号 ID 过长").nullish(),
});

const wechatUpdateSchema = z.object({
  accountName: z.string().trim().min(1, "公众号名称不能为空").max(100, "公众号名称最长 100 个字").optional(),
  accountId: z.string().trim().max(200, "公众号 ID 过长").nullish(),
});

const settingsSchema = z
  .object({
    xSearchIntervalSeconds: z
      .number()
      .int({ error: "X 搜索间隔必须是整数秒" })
      .min(1, "X 搜索间隔至少 1 秒")
      .max(86_400, "X 搜索间隔最多 86400 秒")
      .optional(),
    xKeywordLimit: z
      .number()
      .int({ error: "X 关键词总数上限必须是整数" })
      .min(1, "X 关键词总数上限至少 1 个")
      .max(500, "X 关键词总数上限最多 500 个")
      .optional(),
    maxAgeDays: z
      .number()
      .int({ error: "时效门槛必须是整数天" })
      .min(1, "时效门槛至少 1 天")
      .max(3650, "时效门槛最多 3650 天")
      .optional(),
  })
  .refine(
    (value) =>
      value.xSearchIntervalSeconds !== undefined ||
      value.xKeywordLimit !== undefined ||
      value.maxAgeDays !== undefined,
    { message: "没有要更新的设置项" },
  );

export interface SettingsConfig {
  xSearchIntervalSeconds: number;
  xKeywordLimit: number;
  maxAgeDays: number;
}

export const DEFAULT_SETTINGS: SettingsConfig = {
  xSearchIntervalSeconds: 30,
  xKeywordLimit: 6,
  maxAgeDays: 20,
};

const SETTING_KEYS = {
  xSearchIntervalSeconds: "x_search_interval_seconds",
  xKeywordLimit: "x_keyword_limit",
  maxAgeDays: "max_age_days",
} as const;

const DEFAULT_TOPIC_ORDER = "favorite" as const;
const DEFAULT_WINDOW_DAYS = 30;
const DEFAULT_FETCH_LIMIT = 20;

export interface TagConfig {
  id: number;
  topicId: number;
  name: string;
  enabled: boolean;
}

/** 主题画像：后台主题配置和给定时任务的画像接口共用这四个字段。 */
export interface TopicProfile {
  id: number;
  name: string;
  interestProfile: string;
  interestProfileVersion: number;
}

export interface TopicConfig extends TopicProfile {
  tags: TagConfig[];
}

export interface KeywordConfig {
  id: number;
  tagId: number;
  source: "bilibili" | "x";
  searchTerm: string;
  /** 停用只影响采集配置，历史条目和 item_tags 都不动。 */
  enabled: boolean;
  bilibiliOrder: "favorite" | "comment" | "like" | "latest" | null;
  windowDays: number | null;
  fetchLimit: number | null;
  xMinLikes: number | null;
  xSinceDate: string | null;
}

export interface EngagementLimitConfig {
  id: number;
  tagId: number;
  source: "bilibili" | "x" | "wechat" | "manual";
  minValue: number | null;
  maxValue: number | null;
}

export interface WechatSubscriptionConfig {
  id: number;
  topicId: number;
  accountName: string;
  accountId: string | null;
}

export interface ConfigSnapshot {
  topics: TopicConfig[];
  keywords: KeywordConfig[];
  engagementLimits: EngagementLimitConfig[];
  wechatSubscriptions: WechatSubscriptionConfig[];
  settings: SettingsConfig;
}

/** 采集脚本每轮开始时读的配置；字段名按 issue #3 的约定固定。 */
export interface IngestKeyword {
  /** 关键词编号；条目入库时写进 item_tags，标明是哪个标签的哪个关键词找到的。 */
  keywordId: number;
  topicId: number;
  topic: string;
  tagId: number;
  tag: string;
  source: "bilibili" | "x";
  searchTerm: string;
  order?: "favorite" | "comment" | "like" | "latest";
  windowDays?: number;
  fetchLimit?: number;
  minLikes?: number | null;
  sinceDate?: string | null;
}

export interface IngestConfig {
  keywords: IngestKeyword[];
  engagementLimits: {
    tagId: number;
    source: "bilibili" | "x" | "wechat" | "manual";
    minValue: number | null;
    maxValue: number | null;
  }[];
  /** 每个标签 × B站/X 中没有 engagement_limits 行的组合；采集脚本按此提示补配置。 */
  tagsWithoutLimits: {
    tagId: number;
    tag: string;
    topicId: number;
    topic: string;
    source: "bilibili" | "x";
  }[];
  wechatSubscriptions: {
    topicId: number;
    topic: string;
    accountName: string;
    accountId: string | null;
  }[];
  xSearchIntervalSeconds: number;
  xKeywordLimit: number;
  maxAgeDays: number;
}

interface IdRow {
  id: number;
}

interface TopicRow {
  id: number;
  name: string;
  interest_profile: string;
  interest_profile_version: number;
}

interface TagRow {
  id: number;
  topic_id: number;
  name: string;
  enabled: number;
}

interface KeywordRow {
  id: number;
  tag_id: number;
  source: "bilibili" | "x";
  search_term: string;
  enabled: number;
  bilibili_order: KeywordConfig["bilibiliOrder"];
  window_days: number | null;
  fetch_limit: number | null;
  x_min_likes: number | null;
  x_since_date: string | null;
}

interface LimitRow {
  id: number;
  tag_id: number;
  source: EngagementLimitConfig["source"];
  min_value: number | null;
  max_value: number | null;
}

interface WechatRow {
  id: number;
  topic_id: number;
  account_name: string;
  account_id: string | null;
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ConfigError(400, result.error.issues[0]?.message ?? "参数不合法");
  }
  return result.data;
}

/** 把 SQLite 的约束错误翻成 4xx，避免重复名字、关联不存在这类输入问题变成 500。 */
function translateSqliteError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("UNIQUE constraint failed: topics.name")) throw new ConfigError(409, "主题名称已存在");
  if (message.includes("UNIQUE constraint failed: tags.topic_id, tags.name")) throw new ConfigError(409, "该主题下已有同名标签");
  if (message.includes("UNIQUE constraint failed: keywords.tag_id, keywords.source, keywords.search_term")) {
    throw new ConfigError(409, "该标签下已有相同信源和搜索词的关键词");
  }
  if (message.includes("UNIQUE constraint failed: engagement_limits.tag_id, engagement_limits.source")) {
    throw new ConfigError(409, "该标签在该信源上已有上下限");
  }
  if (message.includes("UNIQUE constraint failed: wechat_subscriptions.topic_id, wechat_subscriptions.account_name")) {
    throw new ConfigError(409, "该主题下已监控这个公众号");
  }
  if (message.includes("FOREIGN KEY constraint failed")) throw new ConfigError(404, "关联的记录不存在");
  if (message.includes("CHECK constraint failed")) throw new ConfigError(400, "取值超出允许范围");
  throw error;
}

function requireTopic(db: DatabaseSync, id: number): void {
  if (!db.prepare("SELECT id FROM topics WHERE id = ?").get(id)) throw new ConfigError(404, "主题不存在");
}

function requireTag(db: DatabaseSync, id: number): void {
  if (!db.prepare("SELECT id FROM tags WHERE id = ?").get(id)) throw new ConfigError(404, "标签不存在");
}

export function readSettings(db: DatabaseSync): SettingsConfig {
  const rows = db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const readPositive = (key: string, fallback: number): number => {
    const value = Number(stored.get(key));
    return Number.isInteger(value) && value > 0 ? value : fallback;
  };
  return {
    xSearchIntervalSeconds: readPositive(SETTING_KEYS.xSearchIntervalSeconds, DEFAULT_SETTINGS.xSearchIntervalSeconds),
    xKeywordLimit: readPositive(SETTING_KEYS.xKeywordLimit, DEFAULT_SETTINGS.xKeywordLimit),
    maxAgeDays: readPositive(SETTING_KEYS.maxAgeDays, DEFAULT_SETTINGS.maxAgeDays),
  };
}

/** 后台快照、单主题读取和画像接口共用这份列映射，避免四个字段各写一遍。 */
function toTopicProfile(row: TopicRow): TopicProfile {
  return {
    id: row.id,
    name: row.name,
    interestProfile: row.interest_profile,
    interestProfileVersion: row.interest_profile_version,
  };
}

export function readConfigSnapshot(db: DatabaseSync): ConfigSnapshot {
  const topicRows = db
    .prepare("SELECT id, name, interest_profile, interest_profile_version FROM topics ORDER BY id")
    .all() as unknown as TopicRow[];
  const tagRows = db.prepare("SELECT id, topic_id, name, enabled FROM tags ORDER BY id").all() as unknown as TagRow[];
  const keywordRows = db
    .prepare(
      `SELECT id, tag_id, source, search_term, enabled, bilibili_order, window_days, fetch_limit, x_min_likes, x_since_date
       FROM keywords ORDER BY id`,
    )
    .all() as unknown as KeywordRow[];
  const limitRows = db
    .prepare("SELECT id, tag_id, source, min_value, max_value FROM engagement_limits ORDER BY id")
    .all() as unknown as LimitRow[];
  const wechatRows = db
    .prepare("SELECT id, topic_id, account_name, account_id FROM wechat_subscriptions ORDER BY id")
    .all() as unknown as WechatRow[];

  const tagsByTopic = new Map<number, TagConfig[]>();
  for (const row of tagRows) {
    const list = tagsByTopic.get(row.topic_id) ?? [];
    list.push({ id: row.id, topicId: row.topic_id, name: row.name, enabled: row.enabled === 1 });
    tagsByTopic.set(row.topic_id, list);
  }

  return {
    topics: topicRows.map((row) => ({ ...toTopicProfile(row), tags: tagsByTopic.get(row.id) ?? [] })),
    keywords: keywordRows.map((row) => ({
      id: row.id,
      tagId: row.tag_id,
      source: row.source,
      searchTerm: row.search_term,
      enabled: row.enabled === 1,
      bilibiliOrder: row.bilibili_order,
      windowDays: row.window_days,
      fetchLimit: row.fetch_limit,
      xMinLikes: row.x_min_likes,
      xSinceDate: row.x_since_date,
    })),
    engagementLimits: limitRows.map((row) => ({
      id: row.id,
      tagId: row.tag_id,
      source: row.source,
      minValue: row.min_value,
      maxValue: row.max_value,
    })),
    wechatSubscriptions: wechatRows.map((row) => ({
      id: row.id,
      topicId: row.topic_id,
      accountName: row.account_name,
      accountId: row.account_id,
    })),
    settings: readSettings(db),
  };
}

/** 每次读都查库，不做进程内缓存：后台改完立即对下一轮采集生效。 */
export function buildIngestConfig(db: DatabaseSync): IngestConfig {
  const keywordRows = db
    .prepare(
      `SELECT k.id, g.topic_id, t.name AS topic_name, k.tag_id, g.name AS tag_name,
              k.source, k.search_term, k.enabled, k.bilibili_order, k.window_days, k.fetch_limit,
              k.x_min_likes, k.x_since_date
       FROM keywords k
       JOIN tags g ON g.id = k.tag_id
       JOIN topics t ON t.id = g.topic_id
       WHERE k.enabled = 1 AND g.enabled = 1
       ORDER BY k.id`,
    )
    .all() as unknown as (KeywordRow & { topic_id: number; topic_name: string; tag_name: string })[];

  const keywords: IngestKeyword[] = keywordRows.map((row) => {
    const base = {
      keywordId: row.id,
      topicId: row.topic_id,
      topic: row.topic_name,
      tagId: row.tag_id,
      tag: row.tag_name,
      source: row.source,
      searchTerm: row.search_term,
    };
    if (row.source === "bilibili") {
      return {
        ...base,
        order: row.bilibili_order ?? DEFAULT_TOPIC_ORDER,
        windowDays: row.window_days ?? DEFAULT_WINDOW_DAYS,
        fetchLimit: row.fetch_limit ?? DEFAULT_FETCH_LIMIT,
      };
    }
    return { ...base, minLikes: row.x_min_likes, sinceDate: row.x_since_date };
  });

  const limits = db
    .prepare("SELECT tag_id, source, min_value, max_value FROM engagement_limits ORDER BY id")
    .all() as unknown as LimitRow[];
  // 只有「没有那一行」才算没设上下限；行存在但上下限都为 NULL 是用户主动保存过的配置。
  const tagsWithoutLimitRows = db
    .prepare(
      `SELECT g.id AS tag_id, g.name AS tag_name, t.id AS topic_id, t.name AS topic_name, s.source AS source
       FROM tags g
       JOIN topics t ON t.id = g.topic_id
       CROSS JOIN (SELECT 'bilibili' AS source UNION ALL SELECT 'x' AS source) s
       LEFT JOIN engagement_limits e ON e.tag_id = g.id AND e.source = s.source
       WHERE e.id IS NULL AND g.enabled = 1
       ORDER BY g.id, s.source`,
    )
    .all() as unknown as {
    tag_id: number;
    tag_name: string;
    topic_id: number;
    topic_name: string;
    source: "bilibili" | "x";
  }[];
  const subscriptions = db
    .prepare(
      `SELECT w.topic_id, t.name AS topic_name, w.account_name, w.account_id
       FROM wechat_subscriptions w JOIN topics t ON t.id = w.topic_id
       ORDER BY w.id`,
    )
    .all() as unknown as { topic_id: number; topic_name: string; account_name: string; account_id: string | null }[];

  return {
    keywords,
    engagementLimits: limits.map((row) => ({
      tagId: row.tag_id,
      source: row.source,
      minValue: row.min_value,
      maxValue: row.max_value,
    })),
    tagsWithoutLimits: tagsWithoutLimitRows.map((row) => ({
      tagId: row.tag_id,
      tag: row.tag_name,
      topicId: row.topic_id,
      topic: row.topic_name,
      source: row.source,
    })),
    wechatSubscriptions: subscriptions.map((row) => ({
      topicId: row.topic_id,
      topic: row.topic_name,
      accountName: row.account_name,
      accountId: row.account_id,
    })),
    ...readSettings(db),
  };
}

export function createTopic(db: DatabaseSync, input: unknown): TopicConfig {
  const data = parse(topicCreateSchema, input);
  try {
    const row = db
      .prepare("INSERT INTO topics (name, interest_profile) VALUES (?, ?) RETURNING id")
      .get(data.name, data.interestProfile ?? "") as unknown as IdRow;
    return { id: row.id, name: data.name, interestProfile: data.interestProfile ?? "", interestProfileVersion: 0, tags: [] };
  } catch (error) {
    translateSqliteError(error);
  }
}

/**
 * 后台表单和画像 JSON 接口共用的落库逻辑：画像变了才升版本（模型判断要记下用的是哪一版画像），
 * 内容相同不 +1；名称和更新时间一并写回。返回落库后的版本号。
 */
function writeTopic(db: DatabaseSync, current: TopicRow, name: string, interestProfile: string): number {
  const version = interestProfile === current.interest_profile ? current.interest_profile_version : current.interest_profile_version + 1;
  db.prepare(
    `UPDATE topics
     SET name = ?, interest_profile = ?, interest_profile_version = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?`,
  ).run(name, interestProfile, version, current.id);
  return version;
}

export function updateTopic(db: DatabaseSync, id: number, input: unknown): TopicConfig {
  const data = parse(topicUpdateSchema, input);
  const current = db
    .prepare("SELECT id, name, interest_profile, interest_profile_version FROM topics WHERE id = ?")
    .get(id) as unknown as TopicRow | undefined;
  if (!current) throw new ConfigError(404, "主题不存在");

  try {
    writeTopic(db, current, data.name ?? current.name, data.interestProfile ?? current.interest_profile);
  } catch (error) {
    translateSqliteError(error);
  }
  return readTopic(db, id)!;
}

/** 只给定时任务需要的字段；按 id 升序，顺序和后台配置快照一致。 */
export function readTopicProfiles(db: DatabaseSync): TopicProfile[] {
  const rows = db
    .prepare("SELECT id, name, interest_profile, interest_profile_version FROM topics ORDER BY id")
    .all() as unknown as TopicRow[];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    interestProfile: row.interest_profile,
    interestProfileVersion: row.interest_profile_version,
  }));
}

/**
 * 只改兴趣画像，校验比后台表单严（去空白后 1–2000 字），落库走和表单同一段 writeTopic。
 *
 * 边界：版本 +1 会改变初筛身份里的「全部主题画像指纹」和该主题的打分身份（ADR 0001 §2），
 * 但线上 runner 只领取还没初筛的条目，已有 judgment 的条目不会因版本变化自动重跑
 * （ADR 0001 §2「线上不自动重判」）。所以定时任务写画像本身不会立刻触发全库模型调用，
 * 之后新入库的条目才用新画像；要重跑存量条目得另走评测/重判，不由这个接口触发。
 */
export function updateTopicProfile(db: DatabaseSync, id: number, input: unknown): TopicProfile {
  const data = parse(topicProfileSchema, input);
  const current = db
    .prepare("SELECT id, name, interest_profile, interest_profile_version FROM topics WHERE id = ?")
    .get(id) as unknown as TopicRow | undefined;
  if (!current) throw new ConfigError(404, "主题不存在");

  // 存 trim 后的文本：首尾空白不影响模型判断，存原样会让「内容相同」跟着空白变化。
  const interestProfileVersion = writeTopic(db, current, current.name, data.interestProfile);
  return { ...toTopicProfile(current), interestProfile: data.interestProfile, interestProfileVersion };
}

function readTopic(db: DatabaseSync, id: number): TopicConfig | undefined {
  const row = db
    .prepare("SELECT id, name, interest_profile, interest_profile_version FROM topics WHERE id = ?")
    .get(id) as unknown as TopicRow | undefined;
  if (!row) return undefined;
  const tags = db.prepare("SELECT id, topic_id, name, enabled FROM tags WHERE topic_id = ? ORDER BY id").all(id) as unknown as TagRow[];
  return {
    ...toTopicProfile(row),
    tags: tags.map((tag) => ({ id: tag.id, topicId: tag.topic_id, name: tag.name, enabled: tag.enabled === 1 })),
  };
}

export function deleteTopic(db: DatabaseSync, id: number): void {
  const result = db.prepare("DELETE FROM topics WHERE id = ?").run(id);
  if (result.changes === 0) throw new ConfigError(404, "主题不存在");
}

export function createTag(db: DatabaseSync, input: unknown): TagConfig {
  const data = parse(tagCreateSchema, input);
  requireTopic(db, data.topicId);
  try {
    const row = db
      .prepare("INSERT INTO tags (topic_id, name) VALUES (?, ?) RETURNING id")
      .get(data.topicId, data.name) as unknown as IdRow;
    return { id: row.id, topicId: data.topicId, name: data.name, enabled: true };
  } catch (error) {
    translateSqliteError(error);
  }
}

export function updateTag(db: DatabaseSync, id: number, input: unknown): TagConfig {
  const data = parse(tagUpdateSchema, input);
  const current = db
    .prepare("SELECT id, topic_id, name, enabled FROM tags WHERE id = ?")
    .get(id) as unknown as TagRow | undefined;
  if (!current) throw new ConfigError(404, "标签不存在");
  const name = data.name ?? current.name;
  const enabled = data.enabled ?? (current.enabled === 1);
  try {
    db.prepare(
      `UPDATE tags SET name = ?, enabled = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
    ).run(name, enabled ? 1 : 0, id);
  } catch (error) {
    translateSqliteError(error);
  }
  return { id, topicId: current.topic_id, name, enabled };
}

export function deleteTag(db: DatabaseSync, id: number): void {
  const result = db.prepare("DELETE FROM tags WHERE id = ?").run(id);
  if (result.changes === 0) throw new ConfigError(404, "标签不存在");
}

function keywordValues(data: z.infer<typeof keywordCreateSchema> | z.infer<typeof keywordUpdateSchema>, source: "bilibili" | "x") {
  if (source === "bilibili") {
    if (data.xMinLikes != null || data.xSinceDate != null) {
      throw new ConfigError(400, "B站关键词不设置 X 的点赞下限和日期");
    }
    return {
      bilibiliOrder: data.bilibiliOrder === undefined ? undefined : (data.bilibiliOrder ?? DEFAULT_TOPIC_ORDER),
      windowDays: data.windowDays === undefined ? undefined : (data.windowDays ?? DEFAULT_WINDOW_DAYS),
      fetchLimit: data.fetchLimit === undefined ? undefined : (data.fetchLimit ?? DEFAULT_FETCH_LIMIT),
      xMinLikes: null,
      xSinceDate: null,
    };
  }
  if (data.bilibiliOrder != null || data.windowDays != null || data.fetchLimit != null) {
    throw new ConfigError(400, "X 关键词不设置 B站 的排序、时间范围和取数条数");
  }
  return {
    bilibiliOrder: null,
    windowDays: null,
    fetchLimit: null,
    xMinLikes: data.xMinLikes === undefined ? undefined : (data.xMinLikes ?? null),
    xSinceDate: data.xSinceDate === undefined ? undefined : (data.xSinceDate ?? null),
  };
}

export function createKeyword(db: DatabaseSync, input: unknown): KeywordConfig {
  const data = parse(keywordCreateSchema, input);
  requireTag(db, data.tagId);
  const values = keywordValues(data, data.source);
  try {
    const row = db
      .prepare(
        `INSERT INTO keywords
           (tag_id, source, search_term, bilibili_order, window_days, fetch_limit, x_min_likes, x_since_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id`,
      )
      .get(
        data.tagId,
        data.source,
        data.searchTerm,
        values.bilibiliOrder ?? (data.source === "bilibili" ? DEFAULT_TOPIC_ORDER : null),
        values.windowDays ?? (data.source === "bilibili" ? DEFAULT_WINDOW_DAYS : null),
        values.fetchLimit ?? (data.source === "bilibili" ? DEFAULT_FETCH_LIMIT : null),
        values.xMinLikes ?? null,
        values.xSinceDate ?? null,
      ) as unknown as IdRow;
    return readKeyword(db, row.id)!;
  } catch (error) {
    translateSqliteError(error);
  }
}

function readKeyword(db: DatabaseSync, id: number): KeywordConfig | undefined {
  const row = db
    .prepare(
      `SELECT id, tag_id, source, search_term, enabled, bilibili_order, window_days, fetch_limit, x_min_likes, x_since_date
       FROM keywords WHERE id = ?`,
    )
    .get(id) as unknown as KeywordRow | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    tagId: row.tag_id,
    source: row.source,
    searchTerm: row.search_term,
    enabled: row.enabled === 1,
    bilibiliOrder: row.bilibili_order,
    windowDays: row.window_days,
    fetchLimit: row.fetch_limit,
    xMinLikes: row.x_min_likes,
    xSinceDate: row.x_since_date,
  };
}

export function updateKeyword(db: DatabaseSync, id: number, input: unknown): KeywordConfig {
  const data = parse(keywordUpdateSchema, input);
  const current = readKeyword(db, id);
  if (!current) throw new ConfigError(404, "关键词不存在");
  const values = keywordValues(data, current.source);
  // undefined 表示这次没传、保持原值；null 表示清空或回到默认（B站 的三个条件不允许为空）。
  const next = {
    searchTerm: data.searchTerm ?? current.searchTerm,
    enabled: data.enabled ?? current.enabled,
    bilibiliOrder: values.bilibiliOrder === undefined ? current.bilibiliOrder : values.bilibiliOrder,
    windowDays: values.windowDays === undefined ? current.windowDays : values.windowDays,
    fetchLimit: values.fetchLimit === undefined ? current.fetchLimit : values.fetchLimit,
    xMinLikes: values.xMinLikes === undefined ? current.xMinLikes : values.xMinLikes,
    xSinceDate: values.xSinceDate === undefined ? current.xSinceDate : values.xSinceDate,
  };
  try {
    db.prepare(
      `UPDATE keywords
       SET search_term = ?, enabled = ?, bilibili_order = ?, window_days = ?, fetch_limit = ?,
           x_min_likes = ?, x_since_date = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    ).run(
      next.searchTerm,
      next.enabled ? 1 : 0,
      next.bilibiliOrder,
      next.windowDays,
      next.fetchLimit,
      next.xMinLikes,
      next.xSinceDate,
      id,
    );
  } catch (error) {
    translateSqliteError(error);
  }
  return readKeyword(db, id)!;
}

export function deleteKeyword(db: DatabaseSync, id: number): void {
  const result = db.prepare("DELETE FROM keywords WHERE id = ?").run(id);
  if (result.changes === 0) throw new ConfigError(404, "关键词不存在");
}

export function saveEngagementLimit(db: DatabaseSync, input: unknown): EngagementLimitConfig {
  const data = parse(limitSchema, input);
  requireTag(db, data.tagId);
  const minValue = data.minValue ?? null;
  const maxValue = data.maxValue ?? null;
  // (tag_id, source) 唯一：同一组上下限反复保存就是覆盖，不新增行。
  const existing = db
    .prepare("SELECT id FROM engagement_limits WHERE tag_id = ? AND source = ?")
    .get(data.tagId, data.source) as unknown as IdRow | undefined;
  let id: number;
  try {
    if (existing) {
      db.prepare(
        `UPDATE engagement_limits
         SET min_value = ?, max_value = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(minValue, maxValue, existing.id);
      id = existing.id;
    } else {
      const row = db
        .prepare("INSERT INTO engagement_limits (tag_id, source, min_value, max_value) VALUES (?, ?, ?, ?) RETURNING id")
        .get(data.tagId, data.source, minValue, maxValue) as unknown as IdRow;
      id = row.id;
    }
  } catch (error) {
    translateSqliteError(error);
  }
  // 写入成功后再重判：上下限的修改要立刻作用到库里已有的条目。
  recomputeAllItems(db);
  return { id, tagId: data.tagId, source: data.source, minValue, maxValue };
}

export function deleteEngagementLimit(db: DatabaseSync, id: number): void {
  const result = db.prepare("DELETE FROM engagement_limits WHERE id = ?").run(id);
  if (result.changes === 0) throw new ConfigError(404, "互动量上下限不存在");
  // 删掉上下限后该标签不再参与数字筛选，已有条目要立刻恢复。
  recomputeAllItems(db);
}

export function createWechatSubscription(db: DatabaseSync, input: unknown): WechatSubscriptionConfig {
  const data = parse(wechatCreateSchema, input);
  requireTopic(db, data.topicId);
  try {
    const row = db
      .prepare("INSERT INTO wechat_subscriptions (topic_id, account_name, account_id) VALUES (?, ?, ?) RETURNING id")
      .get(data.topicId, data.accountName, data.accountId ?? null) as unknown as IdRow;
    return { id: row.id, topicId: data.topicId, accountName: data.accountName, accountId: data.accountId ?? null };
  } catch (error) {
    translateSqliteError(error);
  }
}

export function updateWechatSubscription(db: DatabaseSync, id: number, input: unknown): WechatSubscriptionConfig {
  const data = parse(wechatUpdateSchema, input);
  const current = db
    .prepare("SELECT id, topic_id, account_name, account_id FROM wechat_subscriptions WHERE id = ?")
    .get(id) as unknown as WechatRow | undefined;
  if (!current) throw new ConfigError(404, "公众号订阅不存在");
  const accountName = data.accountName ?? current.account_name;
  const accountId = data.accountId === undefined ? current.account_id : (data.accountId ?? null);
  try {
    db.prepare("UPDATE wechat_subscriptions SET account_name = ?, account_id = ? WHERE id = ?").run(
      accountName,
      accountId,
      id,
    );
  } catch (error) {
    translateSqliteError(error);
  }
  return { id, topicId: current.topic_id, accountName, accountId };
}

export function deleteWechatSubscription(db: DatabaseSync, id: number): void {
  const result = db.prepare("DELETE FROM wechat_subscriptions WHERE id = ?").run(id);
  if (result.changes === 0) throw new ConfigError(404, "公众号订阅不存在");
}

export function updateSettings(db: DatabaseSync, input: unknown): SettingsConfig {
  const data = parse(settingsSchema, input);
  const upsert = db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  );
  if (data.xSearchIntervalSeconds !== undefined) {
    upsert.run(SETTING_KEYS.xSearchIntervalSeconds, String(data.xSearchIntervalSeconds));
  }
  if (data.xKeywordLimit !== undefined) {
    upsert.run(SETTING_KEYS.xKeywordLimit, String(data.xKeywordLimit));
  }
  if (data.maxAgeDays !== undefined) {
    upsert.run(SETTING_KEYS.maxAgeDays, String(data.maxAgeDays));
    // 时效门槛改完立刻作用到存量条目；重判内部直接读 settings，不依赖这里的返回值。
    recomputeAllItems(db);
  }
  return readSettings(db);
}

function parseId(value: string | undefined): number {
  return parse(idSchema, Number(value));
}

function jsonRoute(work: (c: Context, value: unknown) => Response | Promise<Response>) {
  return async (c: Context) => {
    const body = await readJsonBody(c);
    if (!body.ok) return badRequest(c, "请求体必须是 JSON");
    return work(c, body.value);
  };
}

/**
 * 登记两类接口：
 * - GET /api/ingest/config 在 src/server/app.ts 的令牌中间件之后，供采集脚本使用。
 * - /api/admin/... 是后台页面和测试共用的管理接口，只绑本机、不做登录。
 */
export function registerConfigRoutes(app: Hono, db: DatabaseSync): void {
  app.get("/api/ingest/config", (c) => c.json(buildIngestConfig(db)));

  const admin = new Hono();

  admin.onError((error, c) => {
    if (error instanceof ConfigError) return c.json({ error: error.message }, error.status);
    console.error(JSON.stringify({ level: "error", msg: "config api failed", error: String(error) }));
    return c.json({ error: "internal_error" }, 500);
  });

  admin.get("/config", (c) => c.json(readConfigSnapshot(db)));

  admin.get("/topics", (c) => c.json(readTopicProfiles(db)));
  // 画像接口沿用模型设置接口的 { error, message } 形状，定时脚本可按 error 区分参数问题和主题不存在。
  admin.put("/topics/:id/profile", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return badRequest(c, "请求体必须是 JSON");
    try {
      return c.json(updateTopicProfile(db, parseId(c.req.param("id")), body.value));
    } catch (error) {
      if (error instanceof ConfigError) {
        return c.json(
          { error: error.status === 404 ? "not_found" : "invalid_request", message: error.message },
          error.status,
        );
      }
      throw error;
    }
  });

  admin.post("/topics", jsonRoute((c, input) => c.json(createTopic(db, input), 201)));
  admin.patch("/topics/:id", jsonRoute((c, input) => c.json(updateTopic(db, parseId(c.req.param("id")), input))));
  admin.delete("/topics/:id", (c) => {
    deleteTopic(db, parseId(c.req.param("id")));
    return c.json({ ok: true });
  });

  admin.post("/tags", jsonRoute((c, input) => c.json(createTag(db, input), 201)));
  admin.patch("/tags/:id", jsonRoute((c, input) => c.json(updateTag(db, parseId(c.req.param("id")), input))));
  admin.delete("/tags/:id", (c) => {
    deleteTag(db, parseId(c.req.param("id")));
    return c.json({ ok: true });
  });

  admin.post("/keywords", jsonRoute((c, input) => c.json(createKeyword(db, input), 201)));
  admin.patch("/keywords/:id", jsonRoute((c, input) => c.json(updateKeyword(db, parseId(c.req.param("id")), input))));
  admin.delete("/keywords/:id", (c) => {
    deleteKeyword(db, parseId(c.req.param("id")));
    return c.json({ ok: true });
  });

  admin.put("/engagement-limits", jsonRoute((c, input) => c.json(saveEngagementLimit(db, input))));
  admin.delete("/engagement-limits/:id", (c) => {
    deleteEngagementLimit(db, parseId(c.req.param("id")));
    return c.json({ ok: true });
  });

  admin.post("/wechat-subscriptions", jsonRoute((c, input) => c.json(createWechatSubscription(db, input), 201)));
  admin.patch("/wechat-subscriptions/:id", jsonRoute((c, input) =>
    c.json(updateWechatSubscription(db, parseId(c.req.param("id")), input)),
  ));
  admin.delete("/wechat-subscriptions/:id", (c) => {
    deleteWechatSubscription(db, parseId(c.req.param("id")));
    return c.json({ ok: true });
  });

  admin.put("/settings", jsonRoute((c, input) => c.json(updateSettings(db, input))));

  app.route("/api/admin", admin);
}
