import type { DatabaseSync } from "node:sqlite";
import type { ItemSource } from "./feed.ts";

/**
 * 数字筛选：按标签 × 信源的互动量上下限判断条目能否进入下一步。
 * 互动量按信源取：B站 取收藏数，X 取点赞数；公众号和手动添加没有可比的互动量。
 * 任何「数据不足」的情况一律放行：没有标签、标签没有该信源的上下限、互动数据缺失
 * 或解析不出有限数值。筛选只负责写和清 out_of_range，不碰其它模块写下的原因。
 */

export interface ScreeningEvaluation {
  outOfRange: boolean;
  /** 落选原因是否真的被改动；原本就是该状态或原因被更高优先级的阶段占着时为 false。 */
  changed: boolean;
}

export type ScreeningEvaluator = (itemId: number) => ScreeningEvaluation | null;

interface EngagementLimit {
  minValue: number | null;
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

/** 上下限在一次判定内保持不变；条目入库和全库重判都先取快照，避免逐条查库。 */
function loadLimits(db: DatabaseSync): Map<string, EngagementLimit> {
  const rows = db
    .prepare("SELECT tag_id, source, min_value, max_value FROM engagement_limits")
    .all() as unknown as LimitRow[];
  const limits = new Map<string, EngagementLimit>();
  for (const row of rows) {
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
  const findItem = db.prepare("SELECT source, engagement, rejection_reason FROM items WHERE id = ?");
  const findTagIds = db.prepare("SELECT tag_id FROM item_tags WHERE item_id = ? ORDER BY tag_id");
  const setReason = db.prepare("UPDATE items SET rejection_reason = ? WHERE id = ?");

  return (itemId: number): ScreeningEvaluation | null => {
    const item = findItem.get(itemId) as ScreeningItem | undefined;
    if (!item) return null;

    let outOfRange = false;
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
        // 下限为空只是不设下限，上限仍然生效；只有整行缺失（或标签/指标缺失）才不筛选。
        // 统筹者确认「没有这一行」才关闭筛选，与配置页「两边都留空才不设限」一致。
        outOfRange = !relevant.some(
          (limit) =>
            (limit.minValue === null || value >= limit.minValue) &&
            (limit.maxValue === null || value <= limit.maxValue),
        );
      }
    }

    let changed = false;
    if (outOfRange) {
      // 只有当前没有任何原因时才写「超出范围」；屏蔽、反馈等既有结论优先。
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

