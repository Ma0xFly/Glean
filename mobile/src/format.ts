const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const SOURCE_LABELS: Record<string, string> = {
  bilibili: "B站",
  x: "X",
  wechat: "公众号",
  manual: "手动添加",
};

const REJECTION_LABELS: Record<string, string> = {
  blocked: "被屏蔽",
  out_of_range: "超出范围",
  disliked: "点过 👎",
  below_threshold: "未达标",
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

export function rejectionReasonLabel(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return REJECTION_LABELS[reason] ?? reason;
}

/** 排序分 0–1，界面统一显示百分制整数；没有打分隐藏而不是显示 0 分。 */
export function scorePercent(score: number | null | undefined): number | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  return Math.min(100, Math.max(0, Math.round(score * 100)));
}

function beijingDayKeyFromTime(time: number): string {
  if (Number.isNaN(time)) return "";
  // 北京无夏令时，直接平移 8 小时再取 UTC 日期，不依赖 Hermes 的 Intl 时区数据。
  return new Date(time + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

export function beijingDayKey(iso: string): string {
  return beijingDayKeyFromTime(Date.parse(iso));
}

export function daySectionTitle(iso: string, now: number = Date.now()): string {
  const key = beijingDayKey(iso);
  if (!key) return "时间未知";
  if (key === beijingDayKeyFromTime(now)) return "今天";
  if (key === beijingDayKeyFromTime(now - DAY_MS)) return "昨天";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return key;
  return `${Number(match[2])}月${Number(match[3])}日`;
}

interface BeijingParts {
  year: number;
  month: number;
  day: number;
  hour: string;
  minute: string;
}

function beijingParts(iso: string): BeijingParts | null {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;
  const date = new Date(time + BEIJING_OFFSET_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: String(date.getUTCHours()).padStart(2, "0"),
    minute: String(date.getUTCMinutes()).padStart(2, "0"),
  };
}

/** 卡片和详情的时间：24 小时内用相对时间，更早显示北京时间。 */
export function formatTime(iso: string | null, now: number = Date.now()): string | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;

  const diff = now - time;
  if (diff >= 0 && diff < 60_000) return "刚刚";
  if (diff >= 0 && diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`;
  if (diff >= 0 && diff < DAY_MS) return `${Math.floor(diff / 3_600_000)} 小时前`;

  const parts = beijingParts(iso);
  if (!parts) return null;
  const nowYear = beijingParts(new Date(now).toISOString())?.year;
  if (parts.year === nowYear) return `${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
  return `${parts.year}年${parts.month}月${parts.day}日`;
}

export interface DaySection<T> {
  key: string;
  title: string;
  data: T[];
}

/** 服务端已按北京采集日排好序，这里只把连续同日的条目切成 SectionList 的分组。 */
export function groupByBeijingDay<T extends { firstSeenAt: string }>(items: readonly T[]): DaySection<T>[] {
  const sections: DaySection<T>[] = [];
  for (const item of items) {
    const key = beijingDayKey(item.firstSeenAt) || "unknown";
    const last = sections[sections.length - 1];
    if (last && last.key === key) {
      last.data.push(item);
      continue;
    }
    sections.push({
      key,
      title: key === "unknown" ? "时间未知" : daySectionTitle(item.firstSeenAt),
      data: [item],
    });
  }
  return sections;
}
