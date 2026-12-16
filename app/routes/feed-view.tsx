import type { FeedTag } from "../../src/server/feed.ts";

// 情报列表和条目详情共用的展示规则：信源中文名、北京时间、互动数据、标签。
// 放在路由目录下而不是 app/components：它只服务这两页，避免把展示逻辑混进通用组件。

const SOURCE_LABELS: Record<string, string> = {
  bilibili: "B站",
  x: "X",
  wechat: "公众号",
  manual: "手动添加",
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

const REJECTION_REASON_LABELS: Record<string, string> = {
  blocked: "被屏蔽",
  out_of_range: "超出范围",
  disliked: "点过 👎",
  below_threshold: "未达标",
};

/** 落选原因在列表、详情和筛选里用同一套中文名。 */
export function rejectionReasonLabel(reason: string): string {
  return REJECTION_REASON_LABELS[reason] ?? reason;
}

/**
 * 排序分是 0–1 的小数，界面统一显示成 0–100 的整数，卡片和详情共用同一口径。
 * 没有打分（null）时返回 null，调用方据此隐藏分数而不是显示 0 分。
 * 发布时间晚于当前时间等边界会让原始分略高于 1，夹在 0–100 避免出现 101 分。
 */
export function scorePercent(score: number | null): number | null {
  if (score === null) return null;
  return Math.min(100, Math.max(0, Math.round(score * 100)));
}

const COLLECTION_METHOD_LABELS: Record<string, string> = {
  keyword: "按关键词搜索",
  account: "按账号取最近发帖",
  // 这是「手动贴链接」的采集方式；信源名仍叫「手动添加」，两者不要混用。
  manual: "手动贴链接",
};

export function collectionMethodLabel(method: string): string {
  return COLLECTION_METHOD_LABELS[method] ?? method;
}

const BEIJING_TIME = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** 库里统一存 UTC ISO；列表和详情都按北京时间显示，服务端与客户端结果一致。 */
export function formatBeijingTime(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = BEIJING_TIME.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

const BEIJING_CLOCK = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * 列表卡片里的短时间：固定北京时区输出 MM-DD HH:mm，不读取 Date.now()，
 * 服务端和客户端水合结果一致；完整时间放在 time 的 title 里，详情页仍用 formatBeijingTime。
 */
export function formatCardPublishedTime(iso: string | null): string | null {
  const full = formatBeijingTime(iso);
  if (!full) return null;
  return full.slice(5);
}

/** 时间轴左侧只放时分，日期已经在分组标头上。 */
export function formatBeijingClock(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : BEIJING_CLOCK.format(date);
}

/**
 * 互动数据的键名由采集脚本按信源决定，这里不预设某信源一定有哪些键：
 * 只渲染对象里实际存在的数字键，已知键翻成中文，未知键保留原名。
 */
const ENGAGEMENT_LABELS: Record<string, string> = {
  view: "播放",
  views: "播放",
  play: "播放",
  plays: "播放",
  play_count: "播放",
  video_view: "播放",
  like: "点赞",
  likes: "点赞",
  like_count: "点赞",
  favorite: "收藏",
  favorites: "收藏",
  favorite_count: "收藏",
  fav: "收藏",
  favs: "收藏",
  comment: "评论",
  comments: "评论",
  comment_count: "评论",
  retweet: "转发",
  retweets: "转发",
  repost: "转发",
  reposts: "转发",
  share: "转发",
  shares: "转发",
  forward: "转发",
  reply: "回复",
  replies: "回复",
  // B站 接口把评论数放在 review 里，弹幕数按 spec 不收。
  review: "评论",
  reviews: "评论",
};

export interface EngagementEntry {
  key: string;
  label: string;
  value: number;
}

export function engagementEntries(engagement: Record<string, unknown> | null): EngagementEntry[] {
  if (!engagement) return [];
  const entries: EngagementEntry[] = [];
  for (const [key, value] of Object.entries(engagement)) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    entries.push({ key, label: ENGAGEMENT_LABELS[key] ?? key, value });
  }
  return entries;
}

/** 中文界面里四位以上用「万」更易读；四舍五入到一位小数，去掉多余的 .0。 */
function formatCount(value: number): string {
  const trim = (scaled: number): string => {
    const fixed = scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1);
    return fixed.replace(/\.0$/, "");
  };
  if (Math.abs(value) >= 100_000_000) return `${trim(value / 100_000_000)}亿`;
  if (Math.abs(value) >= 10_000) return `${trim(value / 10_000)}万`;
  return String(value);
}

export function Engagement({
  data,
  className = "",
}: {
  data: Record<string, unknown> | null;
  className?: string;
}) {
  const entries = engagementEntries(data);
  if (!entries.length) return null;
  return (
    <span className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {entries.map((entry) => (
        <span
          key={entry.key}
          title={entry.key}
          className="inline-flex items-baseline gap-1 rounded-full bg-bg-sunk px-2 py-0.5 text-[11.5px] text-ink-4 ring-1 ring-inset ring-line-soft"
        >
          <span>{entry.label}</span>
          <span className="num font-semibold text-ink-2">{formatCount(entry.value)}</span>
        </span>
      ))}
    </span>
  );
}

export function ItemTags({
  tags,
  className = "",
  limit,
}: {
  tags: FeedTag[];
  className?: string;
  /** 卡片只露前几个标签，多出的收成 +N；详情页不传，显示全部。 */
  limit?: number;
}) {
  if (!tags.length) return null;
  const shown = limit === undefined ? tags : tags.slice(0, limit);
  const hidden = limit === undefined ? [] : tags.slice(limit);
  return (
    <span className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {shown.map((tag) => (
        <span
          key={tag.id}
          title={`主题：${tag.topicName}`}
          className="chip border-transparent bg-accent-soft font-medium text-accent"
        >
          {tag.name}
        </span>
      ))}
      {hidden.length ? (
        <span
          title={`其余标签：${hidden.map((tag) => tag.name).join("、")}`}
          aria-label={`还有 ${hidden.length} 个标签：${hidden.map((tag) => tag.name).join("、")}`}
          className="chip border-transparent bg-bg-sunk font-medium text-ink-4"
        >
          +{hidden.length}
        </span>
      ) : null}
    </span>
  );
}

const CONDITION_LABELS: Record<string, string> = {
  order: "排序",
  sort: "排序",
  windowDays: "时间范围（天）",
  timeRange: "时间范围",
  fetchLimit: "取数条数",
  xMinLikes: "点赞下限",
  sinceDate: "起始日期",
  xSinceDate: "起始日期",
};

const ORDER_LABELS: Record<string, string> = {
  favorite: "收藏",
  comment: "评论",
  like: "点赞",
  latest: "最新",
};

export interface ConditionEntry {
  key: string;
  label: string;
  value: string;
}

/** 采集条件是入库时原样保存的对象；键名未知时照原样显示，不能悄悄丢掉。 */
export function conditionEntries(conditions: Record<string, unknown> | null): ConditionEntry[] {
  if (!conditions) return [];
  return Object.entries(conditions).map(([key, raw]) => {
    let value: string;
    if (raw === null || raw === undefined) value = "未设";
    else if (key === "order" && typeof raw === "string") value = ORDER_LABELS[raw] ?? raw;
    else if (typeof raw === "object") value = JSON.stringify(raw);
    else if (typeof raw === "boolean") value = raw ? "是" : "否";
    else value = String(raw);
    return { key, label: CONDITION_LABELS[key] ?? key, value };
  });
}
