import type { DatabaseSync } from "node:sqlite";
import { readModelSettings, type ModelSettings } from "./model-settings.ts";

/**
 * 读取层：只按当前设置解释数据库里的模型结论，不写库。
 * 因此后台改达标线后，已有条目立即按新口径显示，不需要重新调用模型。
 */

export interface ModelScreening {
  isAd: number;
  hasActionableSteps: number;
  topicId: number | null;
  topicName: string | null;
  topicProbabilities: Record<string, number>;
  topicConfidence: number;
  promptVersion: number;
  interestProfilesVersion: string;
  model: string;
  judgedAt: string;
}

export interface ModelJudgment {
  topicId: number;
  topicName: string | null;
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

export interface ModelVerdict {
  screening: ModelScreening | null;
  judgment: ModelJudgment | null;
  /** 初筛当前通过（广告概率低于阈值且主题非空）；广告、没有主题或还没有初筛时为 false。 */
  screeningPassed: boolean;
  /** 初筛三项和打分都过当前达标线；没有完整判断时为 false。 */
  thresholdPassed: boolean;
  /** 广告概率达到阈值、没有主题，或打分低于当前达标线；没有初筛时为 false。 */
  modelRejected: boolean;
  /** 仅 modelRejected 时有值；有 items.rejection_reason 时读取层优先用那一侧的中文原因。 */
  rejectionDetail: string | null;
  /** 排序分；还没有打分（没有 judgment）时为 null。与排序权重、半衰期和当前时间一起计算。 */
  score: number | null;
}

interface ScreeningJoinRow {
  item_id: number;
  is_ad: number;
  has_actionable_steps: number;
  topic_id: number | null;
  topic_name: string | null;
  topic_probabilities: string;
  topic_confidence: number;
  prompt_version: number;
  interest_profiles_version: string;
  model: string;
  judged_at: string;
}

interface JudgmentJoinRow {
  item_id: number;
  topic_id: number;
  topic_name: string | null;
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

const REJECTION_DETAILS: Record<string, string> = {
  blocked: "被屏蔽",
  out_of_range: "超出范围",
  disliked: "点过 👎",
  below_threshold: "未达标",
};

export function storedRejectionDetail(reason: string | null): string | null {
  return reason === null ? null : (REJECTION_DETAILS[reason] ?? reason);
}

function parseProbabilities(value: string): Record<string, number> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, number>)
      : {};
  } catch {
    return {};
  }
}

/** 概率展示保留两位小数，去掉尾随的 0；0.93 → "0.93"，0.9 → "0.9"。 */
export function probabilityText(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function screeningRejectionDetail(
  screening: ModelScreening,
  judgment: ModelJudgment | null,
  settings: ModelSettings,
): string | null {
  if (screening.isAd >= settings.isAdMax) return `广告概率 ${probabilityText(screening.isAd)}`;
  if (screening.topicId === null) return "不属于任何主题";
  if (!judgment) return null;
  const failures: string[] = [];
  if (judgment.interestFit < settings.fitMin) {
    failures.push(`贴合兴趣 ${judgment.interestFit} < ${settings.fitMin}`);
  }
  if (judgment.actionability < settings.actionableMin) {
    failures.push(`可照做 ${judgment.actionability} < ${settings.actionableMin}`);
  }
  return failures.length ? failures.join(" 或 ") : null;
}

/** 初筛是否通过：广告概率低于当前阈值且选出了主题。初筛门槛只在这里定义一份。 */
function screeningPasses(screening: ModelScreening, settings: ModelSettings): boolean {
  return screening.isAd < settings.isAdMax && screening.topicId !== null;
}

function isThresholdPassed(
  screening: ModelScreening | null,
  judgment: ModelJudgment | null,
  settings: ModelSettings,
): boolean {
  return (
    screening !== null &&
    screeningPasses(screening, settings) &&
    judgment !== null &&
    judgment.interestFit >= settings.fitMin &&
    judgment.actionability >= settings.actionableMin
  );
}

/** 发布天数的分母；单独提出来，评测脚本和测试都能用同一个定义。 */
const DAY_MS = 86_400_000;

/**
 * 排序分 = 打分权重 × (贴合兴趣 + 可照做) / 6 + 新鲜度权重 × exp(−发布天数 / 半衰期)。
 * 发布时间为空或坏值时按入库时间；没有打分按 0，避免未判断条目和低分条目意外同分。
 * nowMs 可由评测脚本注入，测试因此能断言精确值而不用等真实时钟。
 */
export function computeItemScore(
  judgment: Pick<ModelJudgment, "interestFit" | "actionability"> | null,
  publishedAt: string | null,
  firstSeenAt: string,
  settings: Pick<ModelSettings, "scoreWeight" | "freshnessWeight" | "freshnessHalfLifeDays">,
  nowMs: number = Date.now(),
): number {
  if (!judgment) return 0;
  const published = publishedAt ? Date.parse(publishedAt) : Number.NaN;
  const baseline = Number.isFinite(published) ? published : Date.parse(firstSeenAt);
  const days = Number.isFinite(baseline) ? (nowMs - baseline) / DAY_MS : 0;
  return (
    settings.scoreWeight * ((judgment.interestFit + judgment.actionability) / 6) +
    settings.freshnessWeight * Math.exp(-days / settings.freshnessHalfLifeDays)
  );
}

function emptyVerdict(): ModelVerdict {
  return {
    screening: null,
    judgment: null,
    screeningPassed: false,
    thresholdPassed: false,
    modelRejected: false,
    rejectionDetail: null,
    score: null,
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/**
 * 批量读：每个条目只取「最新且 content_hash 与条目当前值一致」的线上初筛，
 * 以及该初筛主题下同内容哈希的最近一次打分。历史版本和评测候选模型只用于审计，
 * 不参与线上判断。
 */
export function readModelVerdicts(
  db: DatabaseSync,
  itemIds: readonly number[],
): Map<number, ModelVerdict> {
  const result = new Map<number, ModelVerdict>();
  if (!itemIds.length) return result;
  const ids = [...new Set(itemIds)];
  const inClause = placeholders(ids.length);
  const settings = readModelSettings(db);
  const itemRows = db
    .prepare(`SELECT id, published_at, first_seen_at FROM items WHERE id IN (${inClause})`)
    .all(...ids) as unknown as { id: number; published_at: string | null; first_seen_at: string }[];
  const itemTimes = new Map(itemRows.map((row) => [row.id, row]));
  // 排序分含新鲜度衰减（连续时间），每次请求都会漂出不同的小数位，导致响应体的弱 ETag 永远变、
  // 304 永远命中不了。新鲜度以天为尺度，按小时取整不影响排序与达标判断，却能让同一小时内的
  // 响应字节完全一致；下一小时分数变化后 ETag 变，自然回落到 200 全量响应。
  const nowMs = Math.floor(Date.now() / 3_600_000) * 3_600_000;

  const screeningRows = db
    .prepare(
      `SELECT s.item_id, s.is_ad, s.has_actionable_steps, s.topic_id, t.name AS topic_name,
              s.topic_probabilities, s.topic_confidence, s.prompt_version,
              s.interest_profiles_version, s.model, s.judged_at
       FROM model_screenings s
       JOIN items i ON i.id = s.item_id AND s.content_hash = i.content_hash
       LEFT JOIN topics t ON t.id = s.topic_id
       WHERE s.item_id IN (${inClause})
         AND s.purpose = 'production'
         AND s.id = (
           SELECT s2.id FROM model_screenings s2
           WHERE s2.item_id = s.item_id AND s2.content_hash = i.content_hash
             AND s2.purpose = 'production'
           ORDER BY s2.judged_at DESC, s2.id DESC
           LIMIT 1
         )`,
    )
    .all(...ids) as unknown as ScreeningJoinRow[];

  const screenings = new Map<number, ScreeningJoinRow>();
  for (const row of screeningRows) screenings.set(row.item_id, row);

  const judgmentRows = db
    .prepare(
      `SELECT j.item_id, j.topic_id, t.name AS topic_name, j.interest_fit, j.actionability,
              j.is_ad, j.reason, j.highlights, j.prompt_version, j.interest_profile_version,
              j.model, j.judged_at
       FROM model_judgments j
       JOIN items i ON i.id = j.item_id AND j.content_hash = i.content_hash
       LEFT JOIN topics t ON t.id = j.topic_id
       WHERE j.item_id IN (${inClause})
         AND j.id = (
           SELECT j2.id FROM model_judgments j2
           WHERE j2.item_id = j.item_id AND j2.topic_id = j.topic_id AND j2.content_hash = i.content_hash
           ORDER BY j2.judged_at DESC, j2.id DESC
           LIMIT 1
         )`,
    )
    .all(...ids) as unknown as JudgmentJoinRow[];

  const judgments = new Map<string, JudgmentJoinRow>();
  for (const row of judgmentRows) judgments.set(`${row.item_id}\u0000${row.topic_id}`, row);

  for (const itemId of ids) {
    const screeningRow = screenings.get(itemId);
    if (!screeningRow) {
      result.set(itemId, emptyVerdict());
      continue;
    }
    const screening: ModelScreening = {
      isAd: screeningRow.is_ad,
      hasActionableSteps: screeningRow.has_actionable_steps,
      topicId: screeningRow.topic_id,
      topicName: screeningRow.topic_name,
      topicProbabilities: parseProbabilities(screeningRow.topic_probabilities),
      topicConfidence: screeningRow.topic_confidence,
      promptVersion: screeningRow.prompt_version,
      interestProfilesVersion: screeningRow.interest_profiles_version,
      model: screeningRow.model,
      judgedAt: screeningRow.judged_at,
    };
    const judgmentRow =
      screening.topicId === null ? undefined : judgments.get(`${itemId}\u0000${screening.topicId}`);
    const judgment: ModelJudgment | null = judgmentRow
      ? {
          topicId: judgmentRow.topic_id,
          topicName: judgmentRow.topic_name,
          interestFit: judgmentRow.interest_fit,
          actionability: judgmentRow.actionability,
          isAd: judgmentRow.is_ad,
          reason: judgmentRow.reason,
          highlights: judgmentRow.highlights,
          promptVersion: judgmentRow.prompt_version,
          interestProfileVersion: judgmentRow.interest_profile_version,
          model: judgmentRow.model,
          judgedAt: judgmentRow.judged_at,
        }
      : null;
    const rejectionDetail = screeningRejectionDetail(screening, judgment, settings);
    const itemTime = itemTimes.get(itemId);
    result.set(itemId, {
      screening,
      judgment,
      screeningPassed: screeningPasses(screening, settings),
      thresholdPassed: isThresholdPassed(screening, judgment, settings),
      modelRejected: rejectionDetail !== null,
      rejectionDetail,
      // 没有 judgment 就没有分数；不能用 0 代替，否则前端会把未打分的条目显示成 0 分。
      score: judgment
        ? computeItemScore(
            judgment,
            itemTime?.published_at ?? null,
            itemTime?.first_seen_at ?? "",
            settings,
            nowMs,
          )
        : null,
    });
  }
  return result;
}

export function readModelVerdict(db: DatabaseSync, itemId: number): ModelVerdict {
  return readModelVerdicts(db, [itemId]).get(itemId) ?? emptyVerdict();
}
