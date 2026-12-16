import type { DatabaseSync } from "node:sqlite";
import type { ItemSource } from "./feed.ts";

/**
 * 数字筛选：按标签 × 信源的互动量上下限 + 发布时效判断条目能否进入下一步。
 * 互动量按信源取：B站 取收藏数，X 取点赞数；公众号和手动添加没有可比的互动量。
 * 任何「数据不足」的情况一律放行：没有标签、标签没有该信源的上下限、互动数据缺失
 * 或解析不出有限数值；发布时间为空或解析不出时间也放行。
 *
 * 下限为空（min_value 为 NULL）等于这个标签在该信源上不做数字筛选，上限也不生效；
 * 多标签条目只要有一个标签这样，整条就不筛选。
 *
 * 时效门槛：published_at 严格早于 now - max_age_days 天才算超龄，正好等于门槛放行。
 * 互动量排除和超龄任一命中都写 out_of_range（同一原因）。
 *
 * 数字筛选只决定还没有反馈的条目：有反馈的条目位置由反馈决定，只有屏蔽规则能覆盖。
 * 因此这里不会再给有反馈的条目写 out_of_range，只把旧版本遗留的
 * 「有反馈却写着 out_of_range」按反馈纠正回来。
 */

export interface ScreeningEvaluation {
  outOfRange: boolean;
  /** 落选原因是否真的被改动；原本就是该状态或原因被更高优先级的阶段占着时为 false。 */
  changed: boolean;
}

export type ScreeningEvaluator = (itemId: number) => ScreeningEvaluation | null;

interface EngagementLimit {
  /** 下限为空的行不会进入快照，所以这里一定有值。 */
  minValue: number;
  maxValue: number | null;
}

const METRIC_BY_SOURCE: Record<ItemSource, "favorite" | "like" | null> = {
  bilibili: "favorite",
  x: "like",
  wechat: null,
  manual: null,
};

interface ScreeningItem {
  source: ItemSource;
  engagement: string | null;
  rejection_reason: string | null;
  published_at: string | null;
}

// 与 config.server.ts 的 DEFAULT_SETTINGS.maxAgeDays 保持一致；这里直接读 settings 表，
// 避免 config.server → rules → screening 的循环依赖。
const MAX_AGE_SETTING_KEY = "max_age_days";
const DEFAULT_MAX_AGE_DAYS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

function loadMaxAgeDays(db: DatabaseSync): number {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(MAX_AGE_SETTING_KEY) as
    | { value: string }
    | undefined;
  const value = Number(row?.value);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_AGE_DAYS;
}

interface LimitRow {
  tag_id: number;
  source: string;
  min_value: number | null;
  max_value: number | null;
}

function limitKey(tagId: number, source: string): string {
  return `${tagId}\u0000${source}`;
}

/**
 * 上下限在一次判定内保持不变；条目入库和全库重判都先取快照，避免逐条查库。
 * 下限为空的行直接跳过：不设下限就是不筛，上限跟着不生效，和整行缺失完全等同。
 */
function loadLimits(db: DatabaseSync): Map<string, EngagementLimit> {
  const rows = db
    .prepare("SELECT tag_id, source, min_value, max_value FROM engagement_limits")
    .all() as unknown as LimitRow[];
  const limits = new Map<string, EngagementLimit>();
  for (const row of rows) {
    if (row.min_value === null) continue;
    limits.set(limitKey(row.tag_id, row.source), { minValue: row.min_value, maxValue: row.max_value });
  }
  return limits;
}

/**
 * 互动数据是入库时原样保存的 JSON 文本。解析不了、不是对象、取值不是有限数字
 * 都按“没有互动量”处理，让条目放行而不是被误伤。
 */
function metricValue(source: ItemSource, engagement: string | null): number | null {
  const metric = METRIC_BY_SOURCE[source];
  if (!metric || !engagement) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(engagement);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const value = (parsed as Record<string, unknown>)[metric];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 一次构造、整批复用。快照只包含上下限；条目本身的状态在调用时读取。
 * 返回 null 表示条目不存在（可能刚被删掉）。
 */
export function createScreeningEvaluator(db: DatabaseSync): ScreeningEvaluator {
  const limits = loadLimits(db);
  // 一批条目共用同一个判定时刻和门槛，避免逐条变化导致边界前后不一致。
  const cutoffMs = Date.now() - loadMaxAgeDays(db) * DAY_MS;
  const findItem = db.prepare("SELECT source, engagement, rejection_reason, published_at FROM items WHERE id = ?");
  const findTagIds = db.prepare("SELECT tag_id FROM item_tags WHERE item_id = ? ORDER BY tag_id");
  const findFeedback = db.prepare("SELECT verdict FROM feedback WHERE item_id = ?");
  const setReason = db.prepare("UPDATE items SET rejection_reason = ? WHERE id = ?");

  return (itemId: number): ScreeningEvaluation | null => {
    const item = findItem.get(itemId) as ScreeningItem | undefined;
    if (!item) return null;

    const publishedMs = item.published_at ? Date.parse(item.published_at) : Number.NaN;
    // 未知发布时间放行；正好在门槛上（等于 cutoff）也放行，超过 20×24h 才淘汰。
    let outOfRange = Number.isFinite(publishedMs) && publishedMs < cutoffMs;
    const tagIds = (findTagIds.all(itemId) as unknown as { tag_id: number }[]).map((row) => row.tag_id);
    const value = metricValue(item.source, item.engagement);
    if (tagIds.length && value !== null) {
      const relevant: EngagementLimit[] = [];
      for (const tagId of tagIds) {
        const limit = limits.get(limitKey(tagId, item.source));
        // 任意一个标签没有该信源的上下限，就当作这个标签不参与筛选。
        if (!limit) {
          relevant.length = 0;
          break;
        }
        relevant.push(limit);
      }
      // 多标签条目取“任一标签放行”的并集语义：所有标签都排除才落选。
      if (relevant.length === tagIds.length) {
        // 下限不可能为空（loadLimits 已经跳过），这里上限为空表示不设上限。
        // 超龄和互动量超出范围取「或」：任一命中都记 out_of_range。
        outOfRange =
          outOfRange ||
          !relevant.some((limit) => value >= limit.minValue && (limit.maxValue === null || value <= limit.maxValue));
      }
    }

    // 有反馈的条目位置由反馈决定：数字筛选算出 outOfRange 只用于返回，不改原因。
    // 唯一的例外是旧版本留下的错误状态——反馈在、原因却是 out_of_range——
    // 这时按反馈纠正（👍 回空原因，👎 回 disliked）；blocked 等其它原因一律不碰。
    const feedback = findFeedback.get(itemId) as { verdict: "up" | "down" } | undefined;
    if (feedback) {
      if (item.rejection_reason !== "out_of_range") return { outOfRange, changed: false };
      setReason.run(feedback.verdict === "down" ? "disliked" : null, itemId);
      return { outOfRange, changed: true };
    }

    let changed = false;
    if (outOfRange) {
      // 只有当前没有任何原因时才写「超出范围」；屏蔽等既有结论优先。
      if (item.rejection_reason === null) {
        setReason.run("out_of_range", itemId);
        changed = true;
      }
    } else if (item.rejection_reason === "out_of_range") {
      // 只清自己写下的原因，误清 disliked/below_threshold 会丢反馈或模型结论。
      setReason.run(null, itemId);
      changed = true;
    }
    return { outOfRange, changed };
  };
}

