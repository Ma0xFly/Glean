import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { readModelSettings, UNTRUSTED_MATERIAL_REMINDER, type ModelSettings } from "./model-settings.ts";

/**
 * 两级模型判断：初筛走 System One，打分走 OpenAI 兼容接口。
 * 推荐理由是独立于两级的展示补充，只写 item_recommendations，不影响条目状态和落选。
 * 单条处理函数（screenItem / scoreItem）是线上 runner 和后续脚本共用的同一份逻辑；
 * 推荐理由只由 runner 调用，不进入评测；这里不读环境变量，模型名、网关和并发由调用方注入。
 */

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** 评测候选模型的初筛写 candidate：只用于对比，不影响条目状态和线上读取。 */
export type ScreeningPurpose = "production" | "candidate";

export interface ModelApiOptions {
  baseUrl: string;
  /** 第一级决策模型名；官方推荐从环境变量 MODEL_SCREENING_NAME 读取。 */
  screeningModel: string;
  /** 第二级打分模型名；官方推荐从环境变量 MODEL_SCORING_NAME 读取。 */
  scoringModel: string;
  apiKey?: string;
  fetchImpl?: FetchLike;
  /**
   * 单次模型请求的超时。默认 60 秒；环境变量入口限制最小 1000ms，
   * 测试为了不拖慢用例可以直接传更小的值。
   */
  requestTimeoutMs?: number;
  /** 只对 screenItem 生效；省略时按线上初筛处理。 */
  screeningPurpose?: ScreeningPurpose;
}

export interface ScreeningRecord {
  id: number;
  itemId: number;
  contentHash: string;
  isAd: number;
  hasActionableSteps: number;
  topicId: number | null;
  topicProbabilities: Record<string, number>;
  topicConfidence: number;
  promptVersion: number;
  interestProfilesVersion: string;
  model: string;
  judgedAt: string;
}

export interface JudgmentRecord {
  id: number;
  itemId: number;
  topicId: number;
  contentHash: string;
  interestFit: number;
  actionability: number;
  isAd: number;
  reason: string;
  highlights: string | null;
  promptVersion: number;
  interestProfileVersion: number;
  model: string;
  judgedAt: string;
}

/** 展示用的中文推荐理由；与两级判断相互独立。 */
interface RecommendationRecord {
  id: number;
  itemId: number;
  contentHash: string;
  recommendation: string;
  model: string;
  promptVersion: number;
  createdAt: string;
}

/** 打分只依赖初筛的这三个结论；单独拆出来，评测脚本不必先查整行初筛。 */
export interface ScoringSource {
  contentHash: string;
  topicId: number | null;
  isAd: number;
}

interface TopicRow {
  id: number;
  name: string;
  interest_profile: string;
  interest_profile_version: number;
}

interface MaterialRow {
  id: number;
  content_hash: string;
  title: string;
  summary: string | null;
  transcript: string | null;
}

interface ScreeningRow {
  id: number;
  item_id: number;
  content_hash: string;
  is_ad: number;
  has_actionable_steps: number;
  topic_id: number | null;
  topic_probabilities: string;
  topic_confidence: number;
  prompt_version: number;
  interest_profiles_version: string;
  model: string;
  judged_at: string;
}

interface JudgmentRow {
  id: number;
  item_id: number;
  topic_id: number;
  content_hash: string;
  interest_fit: number;
  actionability: number;
  is_ad: number;
  reason: string;
  highlights: string | null;
  prompt_version: number;
  interest_profile_version: number;
  model: string;
  judged_at: string;
}

interface RecommendationRow {
  id: number;
  item_id: number;
  content_hash: string;
  recommendation: string;
  model: string;
  prompt_version: number;
  created_at: string;
}

export class ModelCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelCallError";
  }
}

/* ------------------------------------------------------------------------- */
/* 素材                                                                      */
/* ------------------------------------------------------------------------- */

const MATERIAL_HEAD_LENGTH = 2_000;
const MATERIAL_TAIL_LENGTH = 1_000;
const MATERIAL_MIDDLE_WINDOW = 500;
const SENTENCE_ENDS = new Set([..."。！？!?；;\n"]);

/** 从 target 往左找句首（句末字符的下一个位置），找不到返回 null。 */
function previousSentenceStart(chars: readonly string[], target: number, lower: number): number | null {
  for (let index = target - 1; index >= lower; index -= 1) {
    if (SENTENCE_ENDS.has(chars[index]!)) return index + 1;
  }
  return null;
}

/** 从 target 往右找句首；返回位置严格大于 target，避免把开头的句末字符当成边界。 */
function nextSentenceStart(chars: readonly string[], target: number, upper: number): number | null {
  for (let index = target; index < upper; index += 1) {
    if (SENTENCE_ENDS.has(chars[index]!)) return index + 1;
  }
  return null;
}

/**
 * 截取一段不超过 window 的连续文本，尽量让两端落在句子边界上。
 * 附近（250 字内）没有边界时不硬凑，退化为整段切；这对应契约里的边界条件。
 */
function takeSentenceWindow(chars: readonly string[], target: number, middleEnd: number): string {
  const previous = previousSentenceStart(chars, target, MATERIAL_HEAD_LENGTH);
  const next = nextSentenceStart(chars, target, middleEnd);
  let start = target;
  if (previous !== null && target - previous <= 250) {
    start = previous;
  } else if (next !== null && next - target <= 250) {
    start = next;
  }

  const windowEnd = Math.min(start + MATERIAL_MIDDLE_WINDOW, middleEnd);
  let end = start;
  for (let index = start; index < windowEnd; index += 1) {
    if (SENTENCE_ENDS.has(chars[index]!)) end = index + 1;
  }
  // 500 字内只有极短的一句（例如十几个字）时仍然按整段切，避免片段没有信息量。
  if (end - start < 50) end = windowEnd;
  return chars.slice(start, Math.max(end, start)).join("");
}

/**
 * 字幕超过 4000 字时：开头 2000 + 中间两段各最多 500 + 结尾 1000。
 * 入库字幕保持完整，只在构造送模型素材时调用这里。
 */
export function truncateTranscript(transcript: string): string {
  const chars = Array.from(transcript);
  if (chars.length <= 4_000) return transcript;

  const middleStart = MATERIAL_HEAD_LENGTH;
  const middleEnd = chars.length - MATERIAL_TAIL_LENGTH;
  const middleLength = middleEnd - middleStart;
  const head = chars.slice(0, MATERIAL_HEAD_LENGTH).join("");
  const tail = chars.slice(middleEnd).join("");
  const firstTarget = middleStart + Math.floor(middleLength / 3);
  const secondTarget = middleStart + Math.floor((middleLength * 2) / 3);
  const first = takeSentenceWindow(chars, firstTarget, middleEnd);
  const second = takeSentenceWindow(chars, secondTarget, middleEnd);
  return `${head}${first}${second}${tail}`;
}

export interface MaterialItem {
  title: string;
  summary: string | null;
  transcript: string | null;
}

/** 两级送模型的素材格式固定；正文 content 不送。 */
export function buildMaterial(item: MaterialItem): string {
  const summary = item.summary === null || item.summary === "" ? "空" : item.summary;
  const transcript = item.transcript === null || item.transcript === "" ? "空" : truncateTranscript(item.transcript);
  return `标题：${item.title}\n简介：${summary}\n字幕：${transcript}`;
}

/* ------------------------------------------------------------------------- */
/* 身份                                                                      */
/* ------------------------------------------------------------------------- */

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** 用 JSON 数组拼身份，避免字段内容里的分隔符造成两个不同身份偶然相同。 */
export function screeningIdentity(
  contentHash: string,
  promptVersion: number,
  interestProfilesVersion: string,
  model: string,
): string {
  return sha256(JSON.stringify([contentHash, promptVersion, interestProfilesVersion, model]));
}

export function scoringIdentity(
  contentHash: string,
  topicId: number,
  promptVersion: number,
  interestProfileVersion: number,
  model: string,
): string {
  return sha256(JSON.stringify([contentHash, topicId, promptVersion, interestProfileVersion, model]));
}

/** 全部主题画像版本的稳定指纹：按 topic id 升序拼 id:version。 */
export function readInterestProfilesVersion(db: DatabaseSync): string {
  const rows = db
    .prepare("SELECT id, interest_profile_version FROM topics ORDER BY id")
    .all() as unknown as { id: number; interest_profile_version: number }[];
  return rows.map((row) => `${row.id}:${row.interest_profile_version}`).join(",");
}

/* ------------------------------------------------------------------------- */
/* 模型请求                                                                  */
/* ------------------------------------------------------------------------- */

export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

function resolveRequestTimeout(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return DEFAULT_REQUEST_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(value)));
}

function requestError(error: unknown, timeoutMs: number): ModelCallError {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "TimeoutError" || /timeout/i.test(message)) {
    return new ModelCallError(`模型请求超时（timeout ${timeoutMs}ms）：${message}`);
  }
  return new ModelCallError(`模型请求失败：${message}`);
}

async function postJson(
  fetchImpl: FetchLike | undefined,
  url: string,
  body: unknown,
  apiKey: string | undefined,
  requestTimeoutMs: number | undefined,
): Promise<unknown> {
  const key = apiKey?.trim();
  const timeoutMs = resolveRequestTimeout(requestTimeoutMs);
  let response: Response;
  try {
    response = await (fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw requestError(error, timeoutMs);
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw requestError(error, timeoutMs);
  }
  if (!response.ok) {
    throw new ModelCallError(`模型接口返回 ${response.status}：${text.slice(0, 500)}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ModelCallError("模型接口返回的不是 JSON");
  }
}

/* ------------------------------------------------------------------------- */
/* 第一级：System One                                                        */
/* ------------------------------------------------------------------------- */

const noulAnswerSchema = z.object({
  noul: z.number().min(0).max(1),
});

const choiceAnswerSchema = z.object({
  choice: z.string(),
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
  confidence: z.number().min(0).max(1),
});

const systemOneResponseSchema = z.object({
  answers: z.object({
    is_ad: noulAnswerSchema,
    has_actionable_steps: noulAnswerSchema,
    topic: choiceAnswerSchema,
  }),
});

export interface ScreeningQuestions {
  is_ad: { type: "noul"; instructions: string };
  has_actionable_steps: { type: "noul"; instructions: string };
  topic: {
    type: "choice";
    instructions: string;
    criteria: Record<string, string>;
  };
}

function profileSummary(profile: string): string {
  const chars = Array.from(profile.trim());
  if (!chars.length) return "（未填写兴趣画像）";
  return chars.length > 200 ? `${chars.slice(0, 200).join("")}…` : chars.join("");
}

export function buildScreeningQuestions(topics: readonly TopicRow[]): ScreeningQuestions {
  const criteria: Record<string, string> = {};
  for (const topic of topics) {
    criteria[`topic:${topic.id}`] = `${topic.name}：${profileSummary(topic.interest_profile)}`;
  }
  criteria.none = "都不属于";
  return {
    is_ad: {
      type: "noul",
      instructions:
        "这条内容是不是广告或营销内容？给出 0–1 的概率。广告必须有正面依据：自我推广、报名或购买链接、课程销售、优惠码、引流话术等；仅仅提到产品、带链接、或者没提到某个主题都不算广告。",
    },
    has_actionable_steps: {
      type: "noul",
      instructions: "这条内容含不含可以照着做的具体步骤、教程或配置方法？给出 0–1 的概率。",
    },
    topic: {
      type: "choice",
      instructions: "这条内容属于下面哪个主题？只能选一个；都不属于就选「none」，不要为了归类而硬选。",
      criteria,
    },
  };
}

function buildScreeningState(settings: ModelSettings, topics: readonly TopicRow[], material: string): string {
  const profiles = topics.length
    ? topics
        .map((topic) => `主题 ${topic.id}：${topic.name}\n兴趣画像：${topic.interest_profile.trim() || "（未填写）"}`)
        .join("\n\n")
    : "（没有配置主题；只能选择「都不属于」）";
  // 固定提示词里已经提醒过一次；主题画像拼接之后再提醒一次，让素材紧跟着这条最后要求。
  return `${settings.screeningPrompt}\n\n${profiles}\n\n${UNTRUSTED_MATERIAL_REMINDER}\n\n${material}`;
}

function mapScreeningRow(row: ScreeningRow): ScreeningRecord {
  let probabilities: Record<string, number> = {};
  try {
    const parsed = JSON.parse(row.topic_probabilities) as unknown;
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      probabilities = parsed as Record<string, number>;
    }
  } catch {
    // 只有手工改库才会出现坏 JSON；读取层照常返回最近初筛，概率留空。
  }
  return {
    id: row.id,
    itemId: row.item_id,
    contentHash: row.content_hash,
    isAd: row.is_ad,
    hasActionableSteps: row.has_actionable_steps,
    topicId: row.topic_id,
    topicProbabilities: probabilities,
    topicConfidence: row.topic_confidence,
    promptVersion: row.prompt_version,
    interestProfilesVersion: row.interest_profiles_version,
    model: row.model,
    judgedAt: row.judged_at,
  };
}

const SCREENING_COLUMNS = `id, item_id, content_hash, is_ad, has_actionable_steps, topic_id,
  topic_probabilities, topic_confidence, prompt_version, interest_profiles_version, model, judged_at`;

function findScreeningByIdentity(
  db: DatabaseSync,
  itemId: number,
  contentHash: string,
  promptVersion: number,
  interestProfilesVersion: string,
  model: string,
): ScreeningRecord | null {
  const row = db
    .prepare(
      `SELECT ${SCREENING_COLUMNS} FROM model_screenings
       WHERE item_id = ? AND content_hash = ? AND prompt_version = ?
         AND interest_profiles_version = ? AND model = ?`,
    )
    .get(itemId, contentHash, promptVersion, interestProfilesVersion, model) as unknown as ScreeningRow | undefined;
  return row ? mapScreeningRow(row) : null;
}

/**
 * 对单条条目做一次初筛。身份已经存在时直接复用，不产生模型调用。
 * 失败会抛错，由 runner 写 model_call_failures 并安排重试。
 */
export async function screenItem(db: DatabaseSync, itemId: number, options: ModelApiOptions): Promise<ScreeningRecord> {
  const purpose: ScreeningPurpose = options.screeningPurpose === "candidate" ? "candidate" : "production";
  const item = db
    .prepare("SELECT id, content_hash, title, summary, transcript FROM items WHERE id = ?")
    .get(itemId) as unknown as MaterialRow | undefined;
  if (!item) throw new ModelCallError(`条目 ${itemId} 不存在`);

  const settings = readModelSettings(db);
  const profilesVersion = readInterestProfilesVersion(db);
  const existing = findScreeningByIdentity(
    db,
    item.id,
    item.content_hash,
    settings.screeningPromptVersion,
    profilesVersion,
    options.screeningModel,
  );
  if (existing) {
    // 同一身份只有一行：候选模型先跑过时由线上调用把它升级为 production，
    // 否则读层会只看到 candidate 行而误以为还没有初筛。反向不降级。
    if (purpose === "production") {
      db.prepare("UPDATE model_screenings SET purpose = 'production' WHERE id = ? AND purpose = 'candidate'").run(
        existing.id,
      );
      // 另一个 worker 刚写过同身份初筛时，领取者仍要把条目状态推进到 done。
      db.prepare("UPDATE items SET model_status = 'done' WHERE id = ? AND content_hash = ?").run(
        item.id,
        item.content_hash,
      );
    }
    return existing;
  }

  const topics = db
    .prepare("SELECT id, name, interest_profile, interest_profile_version FROM topics ORDER BY id")
    .all() as unknown as TopicRow[];
  const questions = buildScreeningQuestions(topics);
  const state = buildScreeningState(settings, topics, buildMaterial(item));
  const response = await postJson(
    options.fetchImpl,
    `${options.baseUrl.replace(/\/+$/, "")}/v1/systemone`,
    { model: options.screeningModel, state, questions },
    options.apiKey,
    options.requestTimeoutMs,
  );
  const parsed = systemOneResponseSchema.safeParse(response);
  if (!parsed.success) {
    throw new ModelCallError(`初筛输出不合规：${parsed.error.issues[0]?.message ?? "结构错误"}`);
  }

  const choice = parsed.data.answers.topic.choice;
  if (choice !== "none" && !(choice in questions.topic.criteria)) {
    throw new ModelCallError(`初筛输出的主题不在本次选项里：${choice}`);
  }
  const topicId = choice === "none" ? null : Number(choice.slice("topic:".length));
  if (topicId !== null && !Number.isInteger(topicId)) {
    throw new ModelCallError(`初筛输出的主题编号不合法：${choice}`);
  }

  const isAd = parsed.data.answers.is_ad.noul;
  const hasActionableSteps = parsed.data.answers.has_actionable_steps.noul;
  const probabilities = parsed.data.answers.topic.probabilities;
  const confidence = parsed.data.answers.topic.confidence;
  const now = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT OR IGNORE INTO model_screenings
         (item_id, content_hash, is_ad, has_actionable_steps, topic_id, topic_probabilities,
          topic_confidence, prompt_version, interest_profiles_version, model, judged_at, purpose)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      item.id,
      item.content_hash,
      isAd,
      hasActionableSteps,
      topicId,
      JSON.stringify(probabilities),
      confidence,
      settings.screeningPromptVersion,
      profilesVersion,
      options.screeningModel,
      now,
      purpose,
    );
    // 内容在请求期间被采集更新过时不能标 done，否则新内容不会再进初筛队列。
    // 候选模型只做对比，不推进条目状态。
    if (purpose === "production") {
      // 唯一约束不含 purpose：请求期间若已有同身份 candidate 行，INSERT OR IGNORE 会静默忽略。
      // 必须按完整身份把那一行升级为 production，否则读层永远看不到这次线上初筛。
      db.prepare(
        `UPDATE model_screenings SET purpose = 'production'
         WHERE item_id = ? AND content_hash = ? AND prompt_version = ?
           AND interest_profiles_version = ? AND model = ?`,
      ).run(
        item.id,
        item.content_hash,
        settings.screeningPromptVersion,
        profilesVersion,
        options.screeningModel,
      );
      db.prepare("UPDATE items SET model_status = 'done' WHERE id = ? AND content_hash = ?").run(
        item.id,
        item.content_hash,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  const saved = findScreeningByIdentity(
    db,
    item.id,
    item.content_hash,
    settings.screeningPromptVersion,
    profilesVersion,
    options.screeningModel,
  );
  if (!saved) throw new ModelCallError("初筛结果写入后读不回来");
  return saved;
}

/* ------------------------------------------------------------------------- */
/* 第二级：chat completions                                                  */
/* ------------------------------------------------------------------------- */

const scoreOutputSchema = z.object({
  fit: z.number().int().min(0).max(3),
  actionable: z.number().int().min(0).max(3),
  reason: z.string().trim().min(1),
  highlights: z.string(),
});

const chatCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

/** 打分和推荐理由共用同一个 chat completions 请求；只解析外层结构，具体字段由调用方校验。 */
async function requestChatCompletion(
  options: ModelApiOptions,
  system: string,
  material: string,
  label: string,
): Promise<unknown> {
  const response = await postJson(
    options.fetchImpl,
    `${options.baseUrl.replace(/\/+$/, "")}/v1/chat/completions`,
    {
      model: options.scoringModel,
      messages: [
        { role: "system", content: system },
        { role: "user", content: material },
      ],
      response_format: { type: "json_object" },
    },
    options.apiKey,
    options.requestTimeoutMs,
  );
  const completion = chatCompletionSchema.safeParse(response);
  if (!completion.success) {
    throw new ModelCallError(`${label}接口输出不合规：${completion.error.issues[0]?.message ?? "结构错误"}`);
  }
  try {
    return JSON.parse(completion.data.choices[0]!.message.content) as unknown;
  } catch {
    throw new ModelCallError(`${label}输出不是 JSON`);
  }
}

export interface FeedbackReasonRow {
  reason: string;
}

function readRecentFeedbackReasons(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      `SELECT reason FROM feedback
       WHERE reason IS NOT NULL AND reason <> ''
       ORDER BY updated_at DESC, id DESC
       LIMIT 20`,
    )
    .all() as unknown as FeedbackReasonRow[];
  return rows.map((row) => row.reason);
}

function buildScoringSystemPrompt(
  prompt: string,
  topic: TopicRow,
  feedbackReasons: readonly string[],
): string {
  const reasons = feedbackReasons.length ? feedbackReasons.map((reason) => `- ${reason}`).join("\n") : "（暂无）";
  return `${prompt}

主题：${topic.name}
兴趣画像：
${topic.interest_profile.trim() || "（未填写）"}

最近的反馈原因（按更新时间从新到旧，最多 20 条）：
${reasons}`;
}

function mapJudgmentRow(row: JudgmentRow): JudgmentRecord {
  return {
    id: row.id,
    itemId: row.item_id,
    topicId: row.topic_id,
    contentHash: row.content_hash,
    interestFit: row.interest_fit,
    actionability: row.actionability,
    isAd: row.is_ad,
    reason: row.reason,
    highlights: row.highlights,
    promptVersion: row.prompt_version,
    interestProfileVersion: row.interest_profile_version,
    model: row.model,
    judgedAt: row.judged_at,
  };
}

const JUDGMENT_COLUMNS = `id, item_id, topic_id, content_hash, interest_fit, actionability, is_ad,
  reason, highlights, prompt_version, interest_profile_version, model, judged_at`;

function findJudgmentByIdentity(
  db: DatabaseSync,
  itemId: number,
  topicId: number,
  contentHash: string,
  promptVersion: number,
  interestProfileVersion: number,
  model: string,
): JudgmentRecord | null {
  const row = db
    .prepare(
      `SELECT ${JUDGMENT_COLUMNS} FROM model_judgments
       WHERE item_id = ? AND topic_id = ? AND content_hash = ?
         AND prompt_version = ? AND interest_profile_version = ? AND model = ?`,
    )
    .get(itemId, topicId, contentHash, promptVersion, interestProfileVersion, model) as unknown as
    | JudgmentRow
    | undefined;
  return row ? mapJudgmentRow(row) : null;
}

/**
 * 对单条条目按给定主题打一次分。只复用完整身份（内容、主题、提示词版本、
 * 画像版本、模型）相同的 judgment；评测换提示词或模型后会重新调用并另存一行。
 * 线上 runner 另有「同内容同主题有任意 judgment 就跳过」的门槛，所以不会自动重判旧条目。
 * 初筛没有选出主题时返回 null，调用方不应把它排进打分队列。
 */
export async function scoreItem(
  db: DatabaseSync,
  itemId: number,
  screening: ScoringSource,
  options: ModelApiOptions,
): Promise<JudgmentRecord | null> {
  if (screening.topicId === null) return null;
  const item = db
    .prepare("SELECT id, content_hash, title, summary, transcript FROM items WHERE id = ?")
    .get(itemId) as unknown as MaterialRow | undefined;
  if (!item) throw new ModelCallError(`条目 ${itemId} 不存在`);
  if (item.content_hash !== screening.contentHash) {
    throw new ModelCallError(`条目 ${itemId} 的内容已变化，旧初筛不能用于打分`);
  }

  const topic = db
    .prepare("SELECT id, name, interest_profile, interest_profile_version FROM topics WHERE id = ?")
    .get(screening.topicId) as unknown as TopicRow | undefined;
  if (!topic) return null;

  const settings = readModelSettings(db);
  const existing = findJudgmentByIdentity(
    db,
    item.id,
    topic.id,
    item.content_hash,
    settings.scoringPromptVersion,
    topic.interest_profile_version,
    options.scoringModel,
  );
  if (existing) return existing;

  const feedbackReasons = readRecentFeedbackReasons(db);
  const system = buildScoringSystemPrompt(settings.scoringPrompt, topic, feedbackReasons);
  const output = await requestChatCompletion(options, system, buildMaterial(item), "打分");
  const parsed = scoreOutputSchema.safeParse(output);
  if (!parsed.success) {
    throw new ModelCallError(`打分输出不合规：${parsed.error.issues[0]?.message ?? "结构错误"}`);
  }

  // is_ad 记录的是「模型是否判为广告」的结论，固定以 0.5 为界，不随后台达标阈值变化。
  const isAd = screening.isAd >= 0.5 ? 1 : 0;
  db.prepare(
    `INSERT OR IGNORE INTO model_judgments
       (item_id, topic_id, content_hash, interest_fit, actionability, is_ad, reason, highlights,
        prompt_version, interest_profile_version, model)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    item.id,
    topic.id,
    item.content_hash,
    parsed.data.fit,
    parsed.data.actionable,
    isAd,
    parsed.data.reason,
    parsed.data.highlights,
    settings.scoringPromptVersion,
    topic.interest_profile_version,
    options.scoringModel,
  );

  const saved = findJudgmentByIdentity(
    db,
    item.id,
    topic.id,
    item.content_hash,
    settings.scoringPromptVersion,
    topic.interest_profile_version,
    options.scoringModel,
  );
  if (!saved) throw new ModelCallError("打分结果写入后读不回来");
  return saved;
}

/* ------------------------------------------------------------------------- */
/* 展示：推荐理由                                                            */
/* ------------------------------------------------------------------------- */

/** 提示词写死在代码里，本期不做后台配置；改文案时同步升版本，旧行不会被误当成新文案。 */
const RECOMMENDATION_PROMPT_VERSION = 1;

export const RECOMMENDATION_SYSTEM_PROMPT = `你是内容推荐语作者。根据素材用中文写一到两句评价：这条内容讲了什么、为什么值得看。
不打分，不夸大，不复述标题，不翻译标题；只写评价本身，不写“这篇文章”“这个视频”之类的开场，控制在 120 字以内。
${UNTRUSTED_MATERIAL_REMINDER}
只输出 JSON：{"recommendation":"…"}`;

/** 长度按字符数算，避免把汉字按 UTF-16 单元重复计数。 */
const recommendationOutputSchema = z.object({
  recommendation: z
    .string()
    .trim()
    .min(1, "推荐理由不能为空")
    .refine((value) => Array.from(value).length <= 120, "推荐理由不能超过 120 个字符")
    .refine((value) => /\p{Script=Han}/u.test(value), "推荐理由至少要含一个汉字"),
});

interface RecommendationMaterialRow extends MaterialRow {
  source: string;
  content: string | null;
}

/**
 * 公众号常常只有正文、没有简介；把正文放进「简介」一行，避免模型只看到标题。
 * 其它信源保持原有素材格式，不额外送 content。
 */
function buildRecommendationMaterial(item: RecommendationMaterialRow): string {
  const summaryIsEmpty = item.summary === null || item.summary.trim() === "";
  const summary = summaryIsEmpty && item.source === "wechat" ? item.content : item.summary;
  return buildMaterial({ title: item.title, summary, transcript: item.transcript });
}

function mapRecommendationRow(row: RecommendationRow): RecommendationRecord {
  return {
    id: row.id,
    itemId: row.item_id,
    contentHash: row.content_hash,
    recommendation: row.recommendation,
    model: row.model,
    promptVersion: row.prompt_version,
    createdAt: row.created_at,
  };
}

const RECOMMENDATION_COLUMNS = `id, item_id, content_hash, recommendation, model, prompt_version, created_at`;

function findRecommendationByIdentity(
  db: DatabaseSync,
  itemId: number,
  contentHash: string,
  promptVersion: number,
  model: string,
): RecommendationRecord | null {
  const row = db
    .prepare(
      `SELECT ${RECOMMENDATION_COLUMNS} FROM item_recommendations
       WHERE item_id = ? AND content_hash = ? AND prompt_version = ? AND model = ?`,
    )
    .get(itemId, contentHash, promptVersion, model) as unknown as RecommendationRow | undefined;
  return row ? mapRecommendationRow(row) : null;
}

/**
 * 对单条条目生成一次推荐理由；身份（内容哈希、提示词版本、模型）已存在时直接复用。
 * 失败会抛错，由 runner 在进程内累计次数，不写 model_call_failures（那张表的 stage 不含推荐）。
 */
async function recommendItem(
  db: DatabaseSync,
  itemId: number,
  options: ModelApiOptions,
): Promise<RecommendationRecord> {
  const item = db
    .prepare("SELECT id, content_hash, title, summary, transcript, content, source FROM items WHERE id = ?")
    .get(itemId) as unknown as RecommendationMaterialRow | undefined;
  if (!item) throw new ModelCallError(`条目 ${itemId} 不存在`);

  const existing = findRecommendationByIdentity(
    db,
    item.id,
    item.content_hash,
    RECOMMENDATION_PROMPT_VERSION,
    options.scoringModel,
  );
  if (existing) return existing;

  const output = await requestChatCompletion(
    options,
    RECOMMENDATION_SYSTEM_PROMPT,
    buildRecommendationMaterial(item),
    "推荐理由",
  );
  const parsed = recommendationOutputSchema.safeParse(output);
  if (!parsed.success) {
    throw new ModelCallError(`推荐理由输出不合规：${parsed.error.issues[0]?.message ?? "结构错误"}`);
  }

  db.prepare(
    `INSERT OR IGNORE INTO item_recommendations
       (item_id, content_hash, recommendation, model, prompt_version)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(item.id, item.content_hash, parsed.data.recommendation, options.scoringModel, RECOMMENDATION_PROMPT_VERSION);

  const saved = findRecommendationByIdentity(
    db,
    item.id,
    item.content_hash,
    RECOMMENDATION_PROMPT_VERSION,
    options.scoringModel,
  );
  if (!saved) throw new ModelCallError("推荐理由写入后读不回来");
  return saved;
}

/* ------------------------------------------------------------------------- */
/* Runner                                                                    */
/* ------------------------------------------------------------------------- */

export type ModelStage = "screening" | "scoring";

export interface ModelRunnerOptions extends ModelApiOptions {
  db: DatabaseSync;
  screeningConcurrency?: number;
  scoringConcurrency?: number;
  /** 定时轮询间隔；测试可调小。 */
  pollIntervalMs?: number;
  /** 指数退避基数：1s、4s、16s 依次乘 4；测试传 0 可立即重试。 */
  retryBaseMs?: number;
}

export interface ModelRunner {
  start(): void;
  stop(): Promise<void>;
  /** 测试和运维手动触发一轮；重入时返回同一轮的 Promise。 */
  tick(): Promise<void>;
}

const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 16;
const MAX_ATTEMPTS = 3;
const PARAMETER_CHUNK = 500;

function clampConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_CONCURRENCY;
  return Math.min(MAX_CONCURRENCY, Math.max(1, Math.floor(value)));
}

interface ScreeningCandidate {
  id: number;
  content_hash: string;
}

interface FailureRow {
  item_id: number;
  identity: string;
  attempts: number;
  next_attempt_at: string;
}

interface FailureState {
  attempts: number;
  nextAttemptAt: number;
}

function failureKey(itemId: number, identity: string): string {
  return `${itemId}\u0000${identity}`;
}

function readFailureStates(db: DatabaseSync, stage: ModelStage, itemIds: readonly number[]): Map<string, FailureState> {
  const result = new Map<string, FailureState>();
  if (!itemIds.length) return result;
  for (let offset = 0; offset < itemIds.length; offset += PARAMETER_CHUNK) {
    const chunk = itemIds.slice(offset, offset + PARAMETER_CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = db
      .prepare(
        `SELECT item_id, identity, attempts, next_attempt_at FROM model_call_failures
         WHERE stage = ? AND item_id IN (${placeholders})`,
      )
      .all(stage, ...chunk) as unknown as FailureRow[];
    for (const row of rows) {
      result.set(failureKey(row.item_id, row.identity), {
        attempts: row.attempts,
        nextAttemptAt: Date.parse(row.next_attempt_at),
      });
    }
  }
  return result;
}

function canAttempt(failure: FailureState | undefined, nowMs: number): boolean {
  if (!failure) return true;
  if (failure.attempts >= MAX_ATTEMPTS) return false;
  return !Number.isFinite(failure.nextAttemptAt) || failure.nextAttemptAt <= nowMs;
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 1_000);
}

/** 三级共用同一套领取循环：先按剩余并发取候选，再等这一批结束。 */
async function runStage<Candidate extends { id: number }>(
  inFlight: Set<number>,
  concurrency: number,
  candidates: (limit: number) => Candidate[],
  processCandidate: (candidate: Candidate) => Promise<void>,
): Promise<void> {
  while (inFlight.size < concurrency) {
    const slots = concurrency - inFlight.size;
    const batch = candidates(slots);
    if (!batch.length) return;
    await Promise.all(
      batch.map((candidate) => {
        inFlight.add(candidate.id);
        return processCandidate(candidate).finally(() => inFlight.delete(candidate.id));
      }),
    );
  }
}

export function createModelRunner(options: ModelRunnerOptions): ModelRunner {
  const { db } = options;
  const screeningConcurrency = clampConcurrency(options.screeningConcurrency);
  const scoringConcurrency = clampConcurrency(options.scoringConcurrency);
  const pollIntervalMs = options.pollIntervalMs !== undefined && options.pollIntervalMs > 0 ? options.pollIntervalMs : 1_000;
  const retryBaseMs = options.retryBaseMs !== undefined && options.retryBaseMs >= 0 ? options.retryBaseMs : 1_000;

  const screeningInFlight = new Set<number>();
  const scoringInFlight = new Set<number>();
  const recommendationInFlight = new Set<number>();
  // 推荐理由的失败不写 model_call_failures；只在进程内按身份计数，重启后重新给 3 次机会。
  const recommendationFailures = new Map<string, number>();
  // 失败后本轮不再重选，避免一次 tick 就把 3 次机会全部烧完。
  const recommendationAttempted = new Set<number>();
  let timer: NodeJS.Timeout | undefined;
  let ticking: Promise<void> | null = null;

  function recordFailure(stage: ModelStage, itemId: number, identity: string, error: unknown): void {
    const existing = db
      .prepare("SELECT attempts FROM model_call_failures WHERE item_id = ? AND stage = ? AND identity = ?")
      .get(itemId, stage, identity) as { attempts: number } | undefined;
    const attempts = (existing?.attempts ?? 0) + 1;
    const nextAttemptAt = new Date(Date.now() + retryBaseMs * 4 ** (attempts - 1)).toISOString();
    db.prepare(
      `INSERT INTO model_call_failures (stage, item_id, identity, attempts, last_error, next_attempt_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(item_id, stage, identity) DO UPDATE SET
         attempts = excluded.attempts,
         last_error = excluded.last_error,
         next_attempt_at = excluded.next_attempt_at`,
    ).run(stage, itemId, identity, attempts, errorText(error), nextAttemptAt);
  }

  function clearFailure(stage: ModelStage, itemId: number, identity: string): void {
    db.prepare("DELETE FROM model_call_failures WHERE item_id = ? AND stage = ? AND identity = ?").run(
      itemId,
      stage,
      identity,
    );
  }

  function screeningCandidates(limit: number): ScreeningCandidate[] {
    const settings = readModelSettings(db);
    const profilesVersion = readInterestProfilesVersion(db);
    const rows = db
      .prepare(
        `SELECT i.id, i.content_hash
         FROM items i
         WHERE i.model_status = 'pending'
           AND i.rejection_reason IS NULL
          AND NOT EXISTS (
           SELECT 1 FROM model_screenings s
           WHERE s.item_id = i.id AND s.content_hash = i.content_hash AND s.purpose = 'production'
         )
         ORDER BY i.id`,
      )
      .all() as unknown as ScreeningCandidate[];
    const ids = rows.map((row) => row.id);
    const failures = readFailureStates(db, "screening", ids);
    const nowMs = Date.now();
    return rows
      .filter((row) =>
        canAttempt(
          failures.get(
            failureKey(
              row.id,
              screeningIdentity(
                row.content_hash,
                settings.screeningPromptVersion,
                profilesVersion,
                options.screeningModel,
              ),
            ),
          ),
          nowMs,
        ),
      )
      .slice(0, limit);
  }

  async function processScreening(candidate: ScreeningCandidate): Promise<void> {
    const settings = readModelSettings(db);
    const profilesVersion = readInterestProfilesVersion(db);
    const identity = screeningIdentity(
      candidate.content_hash,
      settings.screeningPromptVersion,
      profilesVersion,
      options.screeningModel,
    );
    const claimed = db
      .prepare("UPDATE items SET model_status = 'processing' WHERE id = ? AND model_status = 'pending'")
      .run(candidate.id);
    if (claimed.changes === 0) return;
    try {
      await screenItem(db, candidate.id, options);
      clearFailure("screening", candidate.id, identity);
    } catch (error) {
      try {
        recordFailure("screening", candidate.id, identity, error);
      } finally {
        db.prepare("UPDATE items SET model_status = 'pending' WHERE id = ? AND model_status = 'processing'").run(
          candidate.id,
        );
      }
    }
  }

  interface ScoringCandidate {
    id: number;
    content_hash: string;
    topic_id: number;
    is_ad: number;
    interest_profile_version: number;
  }

  function scoringCandidates(limit: number): ScoringCandidate[] {
    const settings = readModelSettings(db);
    // 线上不自动重判旧条目：同 item+topic+内容哈希只要有过任意版本的 judgment 就跳过。
    // scoreItem 按完整身份复用只服务评测重跑（换提示词/模型后另存一行）。
    const rows = db
      .prepare(
        `SELECT i.id, i.content_hash, s.topic_id, s.is_ad, t.interest_profile_version
         FROM items i
         JOIN model_screenings s
           ON s.item_id = i.id AND s.content_hash = i.content_hash AND s.purpose = 'production'
         JOIN topics t ON t.id = s.topic_id
         WHERE i.rejection_reason IS NULL
           AND s.is_ad < ?
           AND s.id = (
             SELECT s2.id FROM model_screenings s2
            WHERE s2.item_id = i.id AND s2.content_hash = i.content_hash AND s2.purpose = 'production'
           ORDER BY s2.judged_at DESC, s2.id DESC
             LIMIT 1
           )
           AND NOT EXISTS (
             SELECT 1 FROM model_judgments j
             WHERE j.item_id = i.id AND j.topic_id = s.topic_id AND j.content_hash = i.content_hash
           )
         ORDER BY i.id`,
      )
      .all(settings.isAdMax) as unknown as ScoringCandidate[];
    const ids = rows.map((row) => row.id);
    const failures = readFailureStates(db, "scoring", ids);
    const nowMs = Date.now();
    return rows
      .filter((row) =>
        canAttempt(
          failures.get(
            failureKey(
              row.id,
              scoringIdentity(
                row.content_hash,
                row.topic_id,
                settings.scoringPromptVersion,
                row.interest_profile_version,
                options.scoringModel,
              ),
            ),
          ),
          nowMs,
        ),
      )
      .slice(0, limit);
  }

  async function processScoring(candidate: ScoringCandidate): Promise<void> {
    const settings = readModelSettings(db);
    const identity = scoringIdentity(
      candidate.content_hash,
      candidate.topic_id,
      settings.scoringPromptVersion,
      candidate.interest_profile_version,
      options.scoringModel,
    );
    try {
      await scoreItem(
        db,
        candidate.id,
        { contentHash: candidate.content_hash, topicId: candidate.topic_id, isAd: candidate.is_ad },
        options,
      );
      clearFailure("scoring", candidate.id, identity);
    } catch (error) {
      recordFailure("scoring", candidate.id, identity, error);
    }
  }

  interface RecommendationCandidate {
    id: number;
    content_hash: string;
  }

  function recommendationKey(itemId: number, contentHash: string): string {
    return `${itemId}\u0000${contentHash}\u0000${RECOMMENDATION_PROMPT_VERSION}\u0000${options.scoringModel}`;
  }

  function recommendationCandidates(limit: number): RecommendationCandidate[] {
    // 只按当前内容哈希判断有没有推荐理由：内容更新后旧行仍在，但不能算作新内容的理由。
    const rows = db
      .prepare(
        `SELECT i.id, i.content_hash
         FROM items i
         WHERE i.rejection_reason IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM item_recommendations r
             WHERE r.item_id = i.id AND r.content_hash = i.content_hash
           )
         ORDER BY i.id`,
      )
      .all() as unknown as RecommendationCandidate[];
    return rows
      .filter((row) => {
        if (recommendationInFlight.has(row.id) || recommendationAttempted.has(row.id)) return false;
        return (recommendationFailures.get(recommendationKey(row.id, row.content_hash)) ?? 0) < MAX_ATTEMPTS;
      })
      .slice(0, limit);
  }

  async function processRecommendation(candidate: RecommendationCandidate): Promise<void> {
    recommendationAttempted.add(candidate.id);
    const key = recommendationKey(candidate.id, candidate.content_hash);
    try {
      await recommendItem(db, candidate.id, options);
      recommendationFailures.delete(key);
    } catch {
      // 同一身份最多试 3 次；失败不落库，避免把展示层的临时错误混进两级的失败记录。
      recommendationFailures.set(key, (recommendationFailures.get(key) ?? 0) + 1);
    }
  }

  function start(): void {
    if (timer !== undefined) clearInterval(timer);
    db.prepare("UPDATE items SET model_status = 'pending' WHERE model_status = 'processing'").run();
    timer = setInterval(() => {
      void tick().catch((error: unknown) => {
        console.error(JSON.stringify({ level: "error", msg: "model runner tick failed", error: errorText(error) }));
      });
    }, pollIntervalMs);
    timer.unref();
  }

  async function stop(): Promise<void> {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    if (ticking) await ticking;
  }

  function tick(): Promise<void> {
    if (ticking) return ticking;
    ticking = (async () => {
      // 先初筛再打分，最后补推荐理由：推荐不依赖前两级，放在最后不拖慢判断。
      await runStage(screeningInFlight, screeningConcurrency, screeningCandidates, processScreening);
      await runStage(scoringInFlight, scoringConcurrency, scoringCandidates, processScoring);
      // 推荐理由和打分共用同一个并发上限：都是普通 chat completions 请求。
      recommendationAttempted.clear();
      await runStage(recommendationInFlight, scoringConcurrency, recommendationCandidates, processRecommendation);
    })().finally(() => {
      ticking = null;
    });
    return ticking;
  }

  return { start, stop, tick };
}
