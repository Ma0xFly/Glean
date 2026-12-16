import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Form, Link } from "react-router";
import { SEARCH_QUERY_MAX_LENGTH, type FeedItem, type FeedTopic } from "../../../src/server/feed.ts";
import { IconCheck, IconChevronRight, IconClose } from "../icons";
import { buttonClass } from "../ui/Controls";
import { BookmarkButton } from "./BookmarkButton";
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

/** 服务端已经按采集日期倒序（同一天连续）；这里只按北京日期切段，未知时间落在最后。 */
function groupByDay<Item extends FeedItem>(items: Item[]): DayGroup<Item>[] {
  const groups: DayGroup<Item>[] = [];
  for (const item of items) {
    const day = readDay(item.firstSeenAt);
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

export function FeedCard({ item, footer, badge }: { item: FeedItem; footer?: ReactNode; badge?: ReactNode }) {
  const publishedAt = formatBeijingTime(item.publishedAt);
  const percent = scorePercent(item.score);
  // 标题外链开新标签页，当前页不经过详情 loader；本地先记一份已读让卡片立刻换色，
  // 和父级传来的 item.read 取并集，服务端后续回流 true 时也能保持同步。
  const [locallyRead, setLocallyRead] = useState(false);
  const read = item.read || locallyRead;
  return (
    <article
      className={`card-lazy relative min-w-0 py-3.5 lg:card lg:px-[18px] lg:pb-4 lg:pt-4${
        read ? " card-read bg-read-bg hover:bg-read-bg-hover" : ""
      }`}
    >
      <header className="flex min-h-[22px] items-center gap-2 text-[12.5px] leading-[18px] text-ink-4">
        <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-bg-sunk px-2 text-[11.5px] font-medium text-ink-3 ring-1 ring-inset ring-line-soft">
          {sourceLabel(item.source)}
        </span>
        {badge ? <span className="shrink-0">{badge}</span> : null}
        <span className="min-w-0 truncate text-ink-3">{item.author ?? "作者未知"}</span>
        <time dateTime={item.publishedAt ?? undefined} className="mono ml-auto shrink-0 text-[11.5px]">
          {publishedAt ? `发布 ${publishedAt}` : "发布时间未知"}
        </time>
      </header>

      {/* 整张卡片可点进详情；标题和反馈要浮在详情链接层之上，否则点不到。
          链接本身不能加 sr-only：那个类会把它变成绝对定位，铺满卡片的伪元素就只剩 1 像素。 */}
      <Link to={`/items/${item.id}`} className="after:absolute after:inset-0 after:content-['']">
        <span className="sr-only">查看详情：{item.title}</span>
      </Link>
      <h3
        className={`relative z-10 mt-1.5 text-[16.5px] font-semibold leading-[1.5] tracking-tight lg:text-[17px] ${
          read ? "text-read-ink" : "text-ink"
        }`}
      >
        {read ? <span className="sr-only">已读</span> : null}
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          data-mark-read={item.id}
          onClick={() => {
            // 整卡点击由详情页 loader 标已读；标题外链开新标签页，不会经过 loader，
            // 所以先本地置已读让当前卡片立刻换色，再发 keepalive 请求落库，失败不影响打开原文。
            setLocallyRead(true);
            void fetch(`/api/items/${item.id}/read`, { method: "POST", keepalive: true }).catch(() => {});
          }}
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

      {/* 整卡详情链接用伪元素铺满卡片，交互区必须抬到其上，否则收藏和反馈按钮点不到。 */}
      <div className="relative z-10 mt-2 flex items-start justify-end gap-2">
        {footer ? <div className="min-w-0 flex-1">{footer}</div> : null}
        <BookmarkButton itemId={item.id} bookmarked={item.bookmarked} />
      </div>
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
              <TimelineSlot key={item.id} at={item.firstSeenAt}>
                <FeedCard item={item} footer={footer?.(item)} badge={badge?.(item)} />
              </TimelineSlot>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

export type FeedPageView = "fresh" | "liked" | "saved" | "rejected";

export interface PagedFeedQuery {
  view: FeedPageView;
  topicId?: number | null;
  tagId?: number | null;
  q?: string;
  reason?: string | null;
  source?: string | null;
}

function feedApiPath(query: PagedFeedQuery, cursor: string | null): string {
  const params = new URLSearchParams({ view: query.view });
  if (query.topicId != null) params.set("topicId", String(query.topicId));
  if (query.tagId != null) params.set("tagId", String(query.tagId));
  if (query.q) params.set("q", query.q);
  if (query.reason) params.set("reason", query.reason);
  if (query.source) params.set("source", query.source);
  if (cursor !== null) params.set("cursor", cursor);
  return `/api/feed?${params.toString()}`;
}

/** 走 focus 不重挂载的页面尤其需要重置：loader 数据变了说明筛选/搜索也变了，旧游标不能续到新列表。 */
export function usePagedFeed<Item extends FeedItem>({
  items: initialItems,
  nextCursor: initialNextCursor,
  query,
}: {
  items: Item[];
  nextCursor: string | null;
  query: PagedFeedQuery;
}) {
  const [items, setItems] = useState(initialItems);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const queryKey = feedApiPath(query, null);

  useEffect(() => {
    requestSeq.current += 1;
    setItems(initialItems);
    setNextCursor(initialNextCursor);
    setLoadingMore(false);
    setLoadMoreError(null);
    return () => {
      requestSeq.current += 1;
    };
  }, [initialItems, initialNextCursor, queryKey]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    const seq = ++requestSeq.current;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const response = await fetch(feedApiPath(query, nextCursor), { headers: { Accept: "application/json" } });
      if (!response.ok) {
        let message = `加载失败（${response.status}）`;
        try {
          const body = (await response.json()) as { message?: string; error?: string };
          message = body.message ?? body.error ?? message;
        } catch {
          // 非 JSON 错误页保留状态码文案。
        }
        throw new Error(message);
      }
      const payload = (await response.json()) as { items: Item[]; nextCursor: string | null };
      if (seq !== requestSeq.current) return;
      setItems((previous) => {
        const seen = new Set(previous.map((item) => item.id));
        return [...previous, ...payload.items.filter((item) => !seen.has(item.id))];
      });
      setNextCursor(payload.nextCursor ?? null);
    } catch (reason) {
      if (seq !== requestSeq.current) return;
      setLoadMoreError(reason instanceof Error ? reason.message : "加载更多失败，请重试");
    } finally {
      if (seq === requestSeq.current) setLoadingMore(false);
    }
  };

  const handleFeedback = (item: Item, verdict: "up" | "down") => {
    // 与各视图的 SQL 规则保持一致：情报任何反馈都离开；精选只有 👎 离开；
    // 落选列表 👍 离开，👎 会把原因改成 disliked，所以在其它原因筛选下也会离开。
    const remove =
      query.view === "fresh" ||
      (query.view === "liked" && verdict === "down") ||
      (query.view === "rejected" &&
        (verdict === "up" || (query.reason != null && query.reason !== "disliked")));
    if (remove) {
      setItems((previous) => previous.filter((entry) => entry.id !== item.id));
      return;
    }
    if (query.view === "rejected" && verdict === "down") {
      // 无原因筛选时 👎 留在落选列表，但服务端已把原因改成 disliked，卡片不能继续显示旧原因。
      setItems((previous) =>
        previous.map((entry) =>
          entry.id === item.id
            ? { ...entry, rejectionReason: "disliked", rejectionDetail: "点过 👎" }
            : entry,
        ),
      );
    }
  };

  return { items, nextCursor, loadingMore, loadMoreError, loadMore, handleFeedback };
}

export function LoadMoreButton({
  nextCursor,
  loading,
  error,
  onLoadMore,
}: {
  nextCursor: string | null;
  loading: boolean;
  error: string | null;
  onLoadMore: () => void;
}) {
  if (nextCursor === null) return null;
  return (
    <div className="flex flex-col items-center gap-2 py-5">
      <button
        type="button"
        onClick={onLoadMore}
        disabled={loading}
        className={buttonClass("secondary")}
      >
        {loading ? "加载中…" : "加载更多"}
      </button>
      {error ? (
        <p role="alert" className="text-[12.5px] text-hot">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** 情报和精选共用筛选条；basePath 让链接留在当前页面而不是跳回首页，q 也随筛选链接保留。 */
export function feedHref(topicId: number | null, tagId: number | null, basePath = "/", q = ""): string {
  const params = new URLSearchParams();
  if (topicId !== null) params.set("topicId", String(topicId));
  if (tagId !== null) params.set("tagId", String(tagId));
  if (q !== "") params.set("q", q);
  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}

/** 三个列表的空状态共用一份标题分支：搜索无结果优先，不能把「没搜到」说成「筛选后没有」。 */
export function feedEmptyTitle(q: string, filtered: boolean, noun: string): string {
  if (q !== "") return filtered ? `当前筛选下没有找到「${q}」` : `没有找到「${q}」`;
  return filtered ? `当前筛选下还没有${noun}` : `还没有${noun}`;
}

export function TopicBadge({ topicName }: { topicName: string | null }) {
  return (
    <span className="inline-flex h-[22px] max-w-[9em] shrink-0 items-center truncate rounded-full bg-bg-sunk px-2 text-[11.5px] text-ink-3 ring-1 ring-inset ring-line-soft">
      {topicName ?? "未归主题"}
    </span>
  );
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

/**
 * 搜索框是普通 GET 表单，链接可以收藏、刷新；hidden 带上当前筛选，提交搜索时不丢主题和标签。
 * maxLength 和读取层共用同一个上限，避免输入框允许的值被 loader 悄悄截掉。
 */
export function SearchForm({
  q,
  basePath = "/",
  hidden,
  onSubmit,
  autoFocus,
  className = "",
}: {
  q: string;
  basePath?: string;
  hidden?: Record<string, string | number | null>;
  onSubmit?: () => void;
  autoFocus?: boolean;
  className?: string;
}) {
  return (
    <Form method="get" action={basePath} onSubmit={onSubmit} className={`flex items-center gap-1.5 ${className}`}>
      {Object.entries(hidden ?? {}).map(([name, value]) =>
        value === null || value === "" ? null : <input key={name} type="hidden" name={name} value={value} />,
      )}
      <input
        // q 变化后重建输入框，让筛选链接带来的新值回填、清除搜索后清空。
        key={q}
        type="search"
        name="q"
        defaultValue={q}
        maxLength={SEARCH_QUERY_MAX_LENGTH}
        placeholder="搜索标题或简介"
        aria-label="搜索标题或简介"
        autoFocus={autoFocus}
        className="h-8 min-w-0 flex-1 rounded-full border border-line bg-surface px-3 text-[13px] text-ink outline-none transition-colors placeholder:text-ink-4 focus:border-accent"
      />
      <button
        type="submit"
        className="h-8 shrink-0 rounded-full bg-bg-sunk px-3 text-[12.5px] font-medium text-ink-3 transition-colors hover:bg-bg-muted hover:text-ink"
      >
        搜索
      </button>
    </Form>
  );
}

/** 搜索词和主题/标签一样做成可清除的胶囊；清除时保留其它筛选。 */
export function SearchChip({ q, clearHref }: { q: string; clearHref: string }) {
  return (
    <Link
      to={clearHref}
      aria-label={`取消搜索：${q}`}
      className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-full bg-accent-soft pl-3 pr-2 text-[12.5px] font-medium text-accent"
    >
      {/* 上限 100 字的关键词也可能很长，胶囊不能把整行撑出屏幕。 */}
      <span className="truncate">搜索：{q}</span>
      <IconClose size={13} className="shrink-0" />
    </Link>
  );
}

/**
 * 标签按主题分组：未选主题时每组标题加标签，选中主题后只留这一组。
 * href 由页面传入，情报/精选保留当前页，落选页还要带上原因和信源。
 */
export function TagFilterRow({
  topics,
  topicId,
  tagId,
  href,
}: {
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
  href: (topicId: number | null, tagId: number | null) => string;
}) {
  const selected = topicId === null ? null : topics.find((topic) => topic.id === topicId) ?? null;
  const groups = topics.filter((topic) => topic.tags.length > 0);
  return (
    <div role="group" aria-label="标签筛选" className="flex items-start gap-2 py-1">
      <span className="shrink-0 pr-1 pt-[7px] text-[12px] text-ink-4">标签</span>
      {topicId !== null ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <FilterPill to={href(topicId, null)} active={tagId === null}>
            全部标签
          </FilterPill>
          {(selected?.tags ?? []).map((tag) => (
            <FilterPill key={tag.id} to={href(topicId, tag.id)} active={tagId === tag.id}>
              {tag.name}
            </FilterPill>
          ))}
          {selected === null || selected.tags.length === 0 ? (
            <span className="py-[5px] text-[12.5px] text-ink-4">这个主题还没有标签</span>
          ) : null}
        </div>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2">
          {/* 未选主题时没有「全部标签」入口，选中标签后补一个，落选页没有已选胶囊，只能靠它清除。 */}
          {tagId !== null ? (
            <FilterPill to={href(null, null)} active={false}>
              全部标签
            </FilterPill>
          ) : null}
          {groups.map((topic) => (
            <div
              key={topic.id}
              role="group"
              aria-label={`${topic.name} 标签`}
              className="flex min-w-0 flex-wrap items-center gap-1.5"
            >
              <span className="shrink-0 pr-0.5 text-[12px] text-ink-4">{topic.name}</span>
              {topic.tags.map((tag) => (
                <FilterPill key={tag.id} to={href(topic.id, tag.id)} active={tagId === tag.id}>
                  {tag.name}
                </FilterPill>
              ))}
            </div>
          ))}
          {groups.length === 0 ? (
            <span className="py-[5px] text-[12.5px] text-ink-4">还没有标签</span>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** 桌面端只放标签；主题入口在左侧栏，避免顶部再重复一排主题胶囊。 */
export function FeedFilters({
  topics,
  topicId,
  tagId,
  basePath = "/",
  q = "",
}: {
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
  basePath?: string;
  q?: string;
}) {
  return (
    <TagFilterRow
      topics={topics}
      topicId={topicId}
      tagId={tagId}
      href={(nextTopicId, nextTagId) => feedHref(nextTopicId, nextTagId, basePath, q)}
    />
  );
}

/** 已选的筛选做成可取消的胶囊，桌面和手机都显示。 */
export function ActiveFilterChips({
  topics,
  topicId,
  tagId,
  basePath = "/",
  q = "",
}: {
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
  basePath?: string;
  q?: string;
}) {
  const topic = topics.find((entry) => entry.id === topicId) ?? null;
  const tag = topics.flatMap((entry) => entry.tags).find((entry) => entry.id === tagId) ?? null;
  const searching = q !== "";
  if (!topic && !tag && !searching) return null;

  return (
    <div className="flex flex-wrap gap-2 py-2.5">
      {topic ? (
        <Link
          to={feedHref(null, null, basePath, q)}
          aria-label={`取消主题筛选：${topic.name}`}
          className="inline-flex min-h-8 items-center gap-1 rounded-full bg-accent-soft pl-3 pr-2 text-[12.5px] font-medium text-accent"
        >
          主题：{topic.name}
          <IconClose size={13} />
        </Link>
      ) : null}
      {tag ? (
        <Link
          to={feedHref(topicId, null, basePath, q)}
          aria-label={`取消标签筛选：${tag.name}`}
          className="inline-flex min-h-8 items-center gap-1 rounded-full bg-accent-soft pl-3 pr-2 text-[12.5px] font-medium text-accent"
        >
          标签：{tag.name}
          <IconClose size={13} />
        </Link>
      ) : null}
      {searching ? <SearchChip q={q} clearHref={feedHref(topicId, tagId, basePath)} /> : null}
    </div>
  );
}

function SheetChoice({
  to,
  active,
  onClose,
  itemRef,
  children,
}: {
  to: string;
  active: boolean;
  onClose: () => void;
  itemRef?: Ref<HTMLLIElement>;
  children: ReactNode;
}) {
  return (
    <li ref={itemRef}>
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

function SheetTopicGroup({
  topic,
  topicId,
  tagId,
  basePath,
  q = "",
  expanded,
  rowRef,
  selectedTagRef,
  onToggle,
  onClose,
}: {
  topic: FeedTopic;
  topicId: number | null;
  tagId: number | null;
  basePath: string;
  q?: string;
  expanded: boolean;
  rowRef?: Ref<HTMLLIElement>;
  selectedTagRef: Ref<HTMLLIElement>;
  onToggle: () => void;
  onClose: () => void;
}) {
  const active = topicId === topic.id;
  return (
    <li ref={rowRef}>
      <div className={`flex items-center rounded-tile ${active ? "bg-accent-soft" : ""}`}>
        <Link
          to={feedHref(topic.id, null, basePath, q)}
          onClick={onClose}
          aria-current={active ? "true" : undefined}
          className={`flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 pl-3 pr-2 text-[14px] ${
            active ? "font-medium text-accent" : "text-ink-2"
          }`}
        >
          <h3 className="min-w-0 truncate">{topic.name}</h3>
          {active ? <IconCheck size={15} /> : null}
        </Link>
        <button
          type="button"
          aria-label={`${expanded ? "收起" : "展开"} ${topic.name} 的标签`}
          aria-expanded={expanded}
          onClick={onToggle}
          className="grid size-11 shrink-0 place-items-center rounded-tile text-ink-3 active:bg-bg-sunk"
        >
          <IconChevronRight size={16} className={`transition-transform ${expanded ? "rotate-90" : ""}`} />
        </button>
      </div>
      {expanded ? (
        <ul className="pb-1 pl-3">
          <SheetChoice to={feedHref(topic.id, null, basePath, q)} active={active && tagId === null} onClose={onClose}>
            全部标签
          </SheetChoice>
          {topic.tags.map((tag) => (
            <SheetChoice
              key={tag.id}
              to={feedHref(topic.id, tag.id, basePath, q)}
              active={tagId === tag.id}
              onClose={onClose}
              itemRef={tagId === tag.id ? selectedTagRef : undefined}
            >
              {tag.name}
            </SheetChoice>
          ))}
          {topic.tags.length === 0 ? (
            <li className="px-3 py-2.5 text-[12.5px] text-ink-4">这个主题还没有标签</li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

/** 面板主体只在打开时挂载，默认展开当前主题，并把选中项滚进可视区。 */
function SheetBody({
  topics,
  topicId,
  tagId,
  basePath,
  q = "",
  onClose,
}: {
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
  basePath: string;
  q?: string;
  onClose: () => void;
}) {
  const selectedTagTopicId =
    tagId === null ? null : topics.find((topic) => topic.tags.some((tag) => tag.id === tagId))?.id ?? null;
  // 只带 tagId 的链接没有主题；展开标签所属主题，否则选中项藏在收起的分组里。
  const [expanded, setExpanded] = useState<number | null>(topicId ?? selectedTagTopicId);
  const selectedRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <div className="px-4 pt-2">
      <ul className="divide-y divide-line-soft">
        <SheetChoice
          to={feedHref(null, null, basePath, q)}
          active={topicId === null && tagId === null}
          onClose={onClose}
          itemRef={topicId === null && tagId === null ? selectedRef : undefined}
        >
          全部
        </SheetChoice>
        {topics.map((topic) => {
          const groupSelected = topicId === null ? topic.id === selectedTagTopicId : topic.id === topicId;
          return (
            <SheetTopicGroup
              key={topic.id}
              topic={topic}
              topicId={topicId}
              tagId={tagId}
              basePath={basePath}
              q={q}
              expanded={expanded === topic.id}
              rowRef={groupSelected && (tagId === null || topicId === null) ? selectedRef : undefined}
              selectedTagRef={selectedRef}
              onToggle={() => setExpanded((current) => (current === topic.id ? null : topic.id))}
              onClose={onClose}
            />
          );
        })}
      </ul>
      {topics.length === 0 ? <p className="px-3 py-4 text-[13px] text-ink-4">还没有主题和标签。</p> : null}
    </div>
  );
}

/** 手机端的筛选面板：顶部清空，主题分组可展开，组内是全部标签和该主题标签。 */
export function FeedFilterSheet({
  open,
  onClose,
  topics,
  topicId,
  tagId,
  basePath = "/",
  q = "",
}: {
  open: boolean;
  onClose: () => void;
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
  basePath?: string;
  q?: string;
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

        <SheetBody topics={topics} topicId={topicId} tagId={tagId} basePath={basePath} q={q} onClose={onClose} />
      </div>
    </div>
  );
}
