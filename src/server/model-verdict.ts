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
  /** 本 ticket 只看初筛：广告概率达到阈值，或没有选任何主题。 */
  modelRejected: boolean;
  /** 仅 modelRejected 时有值；有 items.rejection_reason 时读取层优先用那一侧的中文原因。 */
  rejectionDetail: string | null;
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
function probabilityText(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function screeningRejectionDetail(screening: ModelScreening, settings: ModelSettings): string | null {
  if (screening.isAd >= settings.isAdMax) return `广告概率 ${probabilityText(screening.isAd)}`;
  if (screening.topicId === null) return "不属于任何主题";
  return null;
}

function emptyVerdict(): ModelVerdict {
  return { screening: null, judgment: null, modelRejected: false, rejectionDetail: null };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/**
 * 批量读：每个条目只取「最新且 content_hash 与条目当前值一致」的初筛，
 * 以及该初筛主题下同内容哈希的最近一次打分。历史版本只用于审计，不参与当前判断。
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

  const screeningRows = db
    .prepare(
      `SELECT s.item_id, s.is_ad, s.has_actionable_steps, s.topic_id, t.name AS topic_name,
              s.topic_probabilities, s.topic_confidence, s.prompt_version,
              s.interest_profiles_version, s.model, s.judged_at
       FROM model_screenings s
       JOIN items i ON i.id = s.item_id AND s.content_hash = i.content_hash
       LEFT JOIN topics t ON t.id = s.topic_id
       WHERE s.item_id IN (${inClause})
         AND s.id = (
           SELECT s2.id FROM model_screenings s2
           WHERE s2.item_id = s.item_id AND s2.content_hash = i.content_hash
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
    const rejectionDetail = screeningRejectionDetail(screening, settings);
    result.set(itemId, {
      screening,
      judgment,
      modelRejected: rejectionDetail !== null,
      rejectionDetail,
    });
  }
  return result;
}

export function readModelVerdict(db: DatabaseSync, itemId: number): ModelVerdict {
  return readModelVerdicts(db, [itemId]).get(itemId) ?? emptyVerdict();
}
