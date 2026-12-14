import { useEffect, type ReactNode } from "react";
import { Link } from "react-router";
import type { FeedItem, FeedTopic } from "../../../src/server/feed.ts";
import { IconCheck, IconClose } from "../icons";
import {
  Engagement,
  ItemTags,
  formatBeijingClock,
  formatBeijingTime,
  scorePercent,
  sourceLabel,
} from "../../routes/feed-view";

// 时间轴、信息卡和筛选条照 LumenBrief（提交 e0a573d）的 features/feed/ 做：
// 日期标头 + 左侧时间栏 + 卡片；手机上日期条通到屏幕两边，卡片之间只用一条分隔线。
// 与参考不同的是卡片把互动数据和标签放大，反馈收进一个不显眼的折叠入口。

const DAY_KEY = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const DAY_DATE = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "long",
  day: "numeric",
});

const DAY_WEEKDAY = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  weekday: "short",
});

interface DayGroup<Item extends FeedItem = FeedItem> {
  key: string;
  date: string;
  weekday: string | null;
  items: Item[];
}

function readDay(iso: string | null): { key: string; date: string; weekday: string } | null {
  if (!iso) return null;
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return null;
  const parts = DAY_KEY.formatToParts(value);
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    key: `${pick("year")}-${pick("month")}-${pick("day")}`,
    date: DAY_DATE.format(value),
    weekday: DAY_WEEKDAY.format(value),
  };
}

/** 服务端已经按发布时间倒序；这里只按北京日期切段，未知时间落在最后。 */
function groupByDay<Item extends FeedItem>(items: Item[]): DayGroup<Item>[] {
  const groups: DayGroup<Item>[] = [];
  for (const item of items) {
    const day = readDay(item.publishedAt);
    const key = day?.key ?? "unknown";
    let group = groups.at(-1);
    if (!group || group.key !== key) {
      group = { key, date: day?.date ?? "时间未知", weekday: day?.weekday ?? null, items: [] };
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

function DayHeader({ group }: { group: DayGroup<FeedItem> }) {
  return (
    <div className="bleed sticky top-[var(--bar-h)] z-20 bg-bg-sunk lg:mx-0 lg:bg-bg lg:px-0">
      <div className="flex h-9 items-center gap-2 lg:h-11 lg:gap-3">
        <time dateTime={group.key === "unknown" ? undefined : group.key} className="text-[14px] font-bold text-ink lg:text-[18px] lg:font-semibold">
          {group.date}
        </time>
        {group.weekday ? <span className="text-[12.5px] text-ink-4">{group.weekday}</span> : null}
        <span className="text-[12.5px] text-ink-4">
          · <span className="num">{group.items.length}</span> 条
        </span>
      </div>
    </div>
  );
}

function TimelineSlot({ at, children }: { at: string | null; children: ReactNode }) {
  return (
    <li className="group/slot">
      <div className="grid grid-cols-1 lg:grid-cols-[62px_24px_minmax(0,1fr)] lg:pb-3">
        <time dateTime={at ?? undefined} className="mono hidden pt-[18px] text-[12.5px] font-semibold leading-6 text-ink-3 lg:block">
          {formatBeijingClock(at) ?? "—"}
        </time>
        <span aria-hidden="true" className="relative hidden lg:block">
          <span className="absolute -bottom-3 left-[11px] top-[30px] w-px bg-line-strong group-last/slot:hidden" />
          <span className="absolute left-[8px] top-[26px] size-[7px] rounded-full bg-accent shadow-[0_0_0_4px_var(--bg)] transition-transform duration-300 group-hover/slot:scale-[1.15]" />
        </span>
        {children}
      </div>
    </li>
  );
}

function FeedCard({ item, footer, badge }: { item: FeedItem; footer?: ReactNode; badge?: ReactNode }) {
  const publishedAt = formatBeijingTime(item.publishedAt);
  const percent = scorePercent(item.score);
  return (
    <article className="relative min-w-0 py-3.5 lg:card lg:px-[18px] lg:pb-4 lg:pt-4">
      <header className="flex min-h-[22px] items-center gap-2 text-[12.5px] leading-[18px] text-ink-4">
        <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-bg-sunk px-2 text-[11.5px] font-medium text-ink-3 ring-1 ring-inset ring-line-soft">
          {sourceLabel(item.source)}
        </span>
        {badge ? <span className="shrink-0">{badge}</span> : null}
        <span className="min-w-0 truncate text-ink-3">{item.author ?? "作者未知"}</span>
        <time dateTime={item.publishedAt ?? undefined} className="mono ml-auto shrink-0 text-[11.5px]">
          {publishedAt ?? "时间未知"}
        </time>
      </header>

      {/* 整张卡片可点进详情；标题和反馈要浮在详情链接层之上，否则点不到。
          链接本身不能加 sr-only：那个类会把它变成绝对定位，铺满卡片的伪元素就只剩 1 像素。 */}
      <Link to={`/items/${item.id}`} className="after:absolute after:inset-0 after:content-['']">
        <span className="sr-only">查看详情：{item.title}</span>
      </Link>
      <h3 className="relative z-10 mt-1.5 text-[16.5px] font-semibold leading-[1.5] tracking-tight text-ink lg:text-[17px]">
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="transition-colors hover:text-accent"
        >
          {item.title}
        </a>
      </h3>
      {/* 只有会进候选的条目才显示「正在生成」；被规则淘汰的条目永远不会有，占位会一直挂着。 */}
      {item.recommendation ? (
        <p className="mt-1 line-clamp-3 text-[13.5px] leading-[1.7] text-ink-3 lg:text-[14px]">{item.recommendation}</p>
      ) : item.recommendable ? (
        <p className="mt-1 text-[13.5px] leading-[1.7] text-ink-4 lg:text-[14px]">正在生成推荐理由…</p>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {percent !== null ? (
          <span
            title={`排序分 ${percent} / 100`}
            className="num inline-flex h-[22px] shrink-0 items-center rounded-full bg-accent-soft px-2 text-[11.5px] font-semibold text-accent"
          >
            {percent} 分
          </span>
        ) : null}
        <ItemTags tags={item.tags} />
        <Engagement data={item.engagement} className="ml-auto" />
      </div>

      {footer ? <div className="relative z-10">{footer}</div> : null}
    </article>
  );
}

export function DayList<Item extends FeedItem>({
  items,
  footer,
  badge,
}: {
  items: Item[];
  footer?: (item: Item) => ReactNode;
  badge?: (item: Item) => ReactNode;
}) {
  const groups = groupByDay(items);
  return (
    <div>
      {groups.map((group) => (
        <section key={group.key} aria-label={group.date}>
          <DayHeader group={group} />
          <ol className="divide-y divide-line-soft lg:divide-y-0 lg:pt-1">
            {group.items.map((item) => (
              <TimelineSlot key={item.id} at={item.publishedAt}>
                <FeedCard item={item} footer={footer?.(item)} badge={badge?.(item)} />
              </TimelineSlot>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

/**
 * 值得读按排序分排会跨日期，不能套日期分组；这里复用同一张卡片和时间轴槽位，
 * 只是不插日期标头，顺序完全由服务端的排序决定。
 */
export function FeedList<Item extends FeedItem>({
  items,
  footer,
  badge,
}: {
  items: Item[];
  footer?: (item: Item) => ReactNode;
  badge?: (item: Item) => ReactNode;
}) {
  return (
    <ol className="divide-y divide-line-soft lg:divide-y-0">
      {items.map((item) => (
        <TimelineSlot key={item.id} at={item.publishedAt}>
          <FeedCard item={item} footer={footer?.(item)} badge={badge?.(item)} />
        </TimelineSlot>
      ))}
    </ol>
  );
}

/** 新料和值得读共用筛选条；basePath 让链接留在当前页面而不是跳回首页。 */
export function feedHref(topicId: number | null, tagId: number | null, basePath = "/"): string {
  const params = new URLSearchParams();
  if (topicId !== null) params.set("topicId", String(topicId));
  if (tagId !== null) params.set("tagId", String(tagId));
  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}

const PILL =
  "inline-flex h-[30px] shrink-0 items-center whitespace-nowrap rounded-full px-3 text-[12.5px] transition-colors";

export function FilterPill({ to, active, children }: { to: string; active: boolean; children: ReactNode }) {
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={`${PILL} ${
        active ? "bg-ink font-medium text-bg" : "bg-bg-sunk text-ink-3 hover:bg-bg-muted hover:text-ink"
      }`}
    >
      {children}
    </Link>
  );
}

function tagGroups(topics: FeedTopic[], topicId: number | null): FeedTopic[] {
  return topicId === null ? topics : topics.filter((topic) => topic.id === topicId);
}

/** 桌面端的一行筛选：主题和标签都在一行里横向滚动。 */
export function FeedFilters({
  topics,
  topicId,
  tagId,
  basePath = "/",
}: {
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
  basePath?: string;
}) {
  const filtered = topicId !== null || tagId !== null;
  return (
    <div className="scrollbar-none flex items-center gap-1.5 overflow-x-auto pb-1 pt-1">
      <span className="shrink-0 pr-1 text-[12px] text-ink-4">主题</span>
      <FilterPill to={feedHref(null, null, basePath)} active={!filtered}>
        全部
      </FilterPill>
      {topics.map((topic) => (
        <FilterPill key={topic.id} to={feedHref(topic.id, null, basePath)} active={topicId === topic.id}>
          {topic.name}
        </FilterPill>
      ))}

      <span className="mx-1.5 h-4 w-px shrink-0 bg-line" aria-hidden="true" />

      <span className="shrink-0 pr-1 text-[12px] text-ink-4">标签</span>
      <FilterPill to={feedHref(topicId, null, basePath)} active={false}>
        全部标签
      </FilterPill>
      {tagGroups(topics, topicId).flatMap((topic) =>
        topic.tags.map((tag) => (
          <FilterPill
            key={tag.id}
            to={feedHref(topic.id, tag.id, basePath)}
            active={tagId === tag.id}
          >
            {topicId === null ? `${topic.name} · ${tag.name}` : tag.name}
          </FilterPill>
        )),
      )}
    </div>
  );
}

/** 已选的筛选做成可取消的胶囊，桌面和手机都显示。 */
export function ActiveFilterChips({
  topics,
  topicId,
  tagId,
  basePath = "/",
}: {
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
  basePath?: string;
}) {
  const topic = topics.find((entry) => entry.id === topicId) ?? null;
  const tag = topics.flatMap((entry) => entry.tags).find((entry) => entry.id === tagId) ?? null;
  if (!topic && !tag) return null;

  return (
    <div className="flex flex-wrap gap-2 py-2.5">
      {topic ? (
        <Link
          to={feedHref(null, null, basePath)}
          aria-label={`取消主题筛选：${topic.name}`}
          className="inline-flex min-h-8 items-center gap-1 rounded-full bg-accent-soft pl-3 pr-2 text-[12.5px] font-medium text-accent"
        >
          主题：{topic.name}
          <IconClose size={13} />
        </Link>
      ) : null}
      {tag ? (
        <Link
          to={feedHref(topicId, null, basePath)}
          aria-label={`取消标签筛选：${tag.name}`}
          className="inline-flex min-h-8 items-center gap-1 rounded-full bg-accent-soft pl-3 pr-2 text-[12.5px] font-medium text-accent"
        >
          标签：{tag.name}
          <IconClose size={13} />
        </Link>
      ) : null}
    </div>
  );
}

function SheetChoice({
  to,
  active,
  onClose,
  children,
}: {
  to: string;
  active: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <li>
      <Link
        to={to}
        onClick={onClose}
        aria-current={active ? "true" : undefined}
        className={`flex min-h-11 items-center justify-between rounded-tile px-3 text-[14px] ${
          active ? "bg-accent-soft font-medium text-accent" : "text-ink-2 active:bg-bg-sunk"
        }`}
      >
        <span className="min-w-0 truncate">{children}</span>
        {active ? <IconCheck size={15} /> : null}
      </Link>
    </li>
  );
}

/** 手机端的筛选面板：主题和标签各一组，选中即应用并关闭。 */
export function FeedFilterSheet({
  open,
  onClose,
  topics,
  topicId,
  tagId,
  basePath = "/",
}: {
  open: boolean;
  onClose: () => void;
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
  basePath?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="筛选">
      <button type="button" aria-label="关闭筛选" onClick={onClose} className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]" />
      <div className="absolute inset-x-0 bottom-0 max-h-[82dvh] overflow-y-auto rounded-t-sheet bg-surface pb-[calc(16px+env(safe-area-inset-bottom))] shadow-[var(--shadow-pop)]">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-surface px-4 py-2">
          <h2 className="text-[15px] font-semibold text-ink">筛选</h2>
          <button type="button" onClick={onClose} aria-label="关闭筛选" autoFocus className="grid size-9 place-items-center rounded-full text-ink-3 active:bg-bg-sunk">
            <IconClose size={18} />
          </button>
        </div>

        <section className="px-4 pt-3">
          <h3 className="pb-1 text-[12px] font-medium text-ink-4">主题</h3>
          <ul className="divide-y divide-line-soft">
            <SheetChoice to={feedHref(null, null, basePath)} active={topicId === null && tagId === null} onClose={onClose}>
              全部
            </SheetChoice>
            {topics.map((topic) => (
              <SheetChoice key={topic.id} to={feedHref(topic.id, null, basePath)} active={topicId === topic.id} onClose={onClose}>
                {topic.name}
              </SheetChoice>
            ))}
          </ul>
        </section>

        <section className="px-4 pt-4">
          <h3 className="pb-1 text-[12px] font-medium text-ink-4">标签</h3>
          <ul className="divide-y divide-line-soft">
            <SheetChoice to={feedHref(topicId, null, basePath)} active={tagId === null} onClose={onClose}>
              全部标签
            </SheetChoice>
            {tagGroups(topics, topicId).flatMap((topic) =>
              topic.tags.map((tag) => (
                <SheetChoice key={tag.id} to={feedHref(topic.id, tag.id, basePath)} active={tagId === tag.id} onClose={onClose}>
                  {topicId === null ? `${topic.name} · ${tag.name}` : tag.name}
                </SheetChoice>
              )),
            )}
          </ul>
        </section>
      </div>
    </div>
  );
}
