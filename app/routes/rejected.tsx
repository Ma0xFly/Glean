import { useState, type ReactNode } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, Link, redirect, useLoaderData, useLocation, useNavigation, useRouteLoaderData } from "react-router";
import { getDatabase } from "../../src/server/database.ts";
import {
  ITEM_SOURCES,
  REJECTION_REASONS,
  normalizeSearchQuery,
  parseEnumParam,
  readRejectedFeed,
  type ItemSource,
  type RejectionReason,
} from "../../src/server/feed.ts";
import { saveItemFormSubmission } from "../../src/server/item-actions.ts";
import {
  DayList,
  FeedSkeleton,
  FilterPill,
  LoadMoreButton,
  SearchChip,
  SearchForm,
  TagFilterRow,
  feedEmptyTitle,
  usePagedFeed,
} from "../components/feed/Feed";
import { FeedbackForm } from "../components/feed/FeedbackForm";
import { PhoneBar, SearchBarButton } from "../components/shell/SiteShell";
import { buttonClass } from "../components/ui/Controls";
import { EmptyState } from "../components/ui/Page";
import { Wordmark } from "../components/Wordmark";
import { rejectionReasonLabel, sourceLabel } from "./feed-view";
import type { loader as rootLoader } from "../root";

export const meta: MetaFunction = () => [
  { title: "落选 · Glean" },
  { name: "description", content: "没有进入信息流的条目和原因" },
];

export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  // 页面容错：筛选参数不合法时按未筛选处理，避免一条坏链接把页面变成 500。
  const topicIdParam = Number(url.searchParams.get("topicId"));
  const topicId = Number.isInteger(topicIdParam) && topicIdParam > 0 ? topicIdParam : null;
  const tagIdParam = Number(url.searchParams.get("tagId"));
  const tagId = Number.isInteger(tagIdParam) && tagIdParam > 0 ? tagIdParam : null;
  const parsedReason = parseEnumParam(url.searchParams.get("reason") ?? undefined, REJECTION_REASONS);
  const parsedSource = parseEnumParam(url.searchParams.get("source") ?? undefined, ITEM_SOURCES);
  const reason = parsedReason.ok ? parsedReason.value : null;
  const source = parsedSource.ok ? parsedSource.value : null;
  const q = normalizeSearchQuery(url.searchParams.get("q"));
  const page = readRejectedFeed(getDatabase(), { topicId, tagId, reason, source, q });
  return {
    topicId,
    tagId,
    reason,
    source,
    q,
    items: page.items,
    nextCursor: page.nextCursor,
  };
}

/** 提交后回到原来的筛选结果；index 参数是 React Router 附加的，不能越积越多。 */
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const submission = saveItemFormSubmission(getDatabase(), Number(form.get("itemId")), form);
  if (!submission.ok) {
    throw data({ error: submission.error, message: submission.message }, { status: submission.status });
  }

  const params = new URLSearchParams(new URL(request.url).searchParams);
  params.delete("index");
  const search = params.toString();
  return redirect(search ? `/rejected?${search}` : "/rejected");
}

interface HrefFilter {
  topicId: number | null;
  reason: RejectionReason | null;
  source: ItemSource | null;
  tagId: number | null;
  q: string;
}

/** 每个筛选链接都带上其它条件，点一个不会把别的筛选清掉。 */
function rejectedHref(filter: HrefFilter): string {
  const params = new URLSearchParams();
  if (filter.topicId !== null) params.set("topicId", String(filter.topicId));
  if (filter.reason !== null) params.set("reason", filter.reason);
  if (filter.source !== null) params.set("source", filter.source);
  if (filter.tagId !== null) params.set("tagId", String(filter.tagId));
  if (filter.q !== "") params.set("q", filter.q);
  const query = params.toString();
  return query ? `/rejected?${query}` : "/rejected";
}

function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="scrollbar-none flex items-center gap-1.5 overflow-x-auto py-1">
      <span className="shrink-0 pr-1 text-[12px] text-ink-4">{label}</span>
      {children}
    </div>
  );
}

export default function Rejected() {
  const {
    items: initialItems,
    nextCursor: initialNextCursor,
    topicId,
    reason,
    source,
    tagId,
    q,
  } = useLoaderData<typeof loader>();
  const topics = useRouteLoaderData<typeof rootLoader>("root")?.topics ?? [];
  const { items, nextCursor, loadingMore, loadMoreError, loadMore, handleFeedback } = usePagedFeed({
    items: initialItems,
    nextCursor: initialNextCursor,
    query: { view: "rejected", topicId, tagId, q, reason, source },
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const location = useLocation();
  const navigation = useNavigation();
  const switching = navigation.state === "loading" && navigation.location?.pathname === location.pathname;
  const searching = q !== "";
  const otherFiltered = topicId !== null || reason !== null || source !== null || tagId !== null;
  const filtered = otherFiltered || searching;
  const href = (patch: Partial<HrefFilter>): string => rejectedHref({ topicId, reason, source, tagId, q, ...patch });

  return (
    <div className="pb-6">
      <PhoneBar
        leading={
          <Link to="/" aria-label="Glean 首页" className="flex h-11 items-center pl-2 pr-2">
            <Wordmark />
          </Link>
        }
        title="落选"
        actions={<SearchBarButton active={searching} expanded={searchOpen} onClick={() => setSearchOpen((open) => !open)} />}
      />
      {searchOpen ? (
        <SearchForm
          q={q}
          basePath="/rejected"
          hidden={{ topicId, tagId, reason, source }}
          autoFocus
          onSubmit={() => setSearchOpen(false)}
          className="w-full py-2 lg:hidden"
        />
      ) : null}

      <header className="hidden items-end justify-between gap-4 pb-3 pt-1 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] tracking-tight text-ink">落选</h1>
          <p className="mt-1 text-[13px] text-ink-3">没进信息流的条目和原因；反馈 👍 可以救回「精选」。</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <SearchForm
            q={q}
            basePath="/rejected"
            hidden={{ topicId, tagId, reason, source }}
            className="w-[220px]"
          />
          <span className="chip num shrink-0">{items.length} 条</span>
        </div>
      </header>

      <div className="flex items-center justify-between py-2 lg:hidden">
        <p className="text-[12.5px] text-ink-4">没进信息流 · 北京时间</p>
        <span className="num text-[12px] text-ink-4">{items.length} 条</span>
      </div>

      <div className="pb-2 pt-1">
        <FilterRow label="原因">
          <FilterPill to={href({ reason: null })} active={reason === null}>
            全部
          </FilterPill>
          {REJECTION_REASONS.map((value) => (
            <FilterPill key={value} to={href({ reason: value })} active={reason === value}>
              {rejectionReasonLabel(value)}
            </FilterPill>
          ))}
        </FilterRow>
        <FilterRow label="信源">
          <FilterPill to={href({ source: null })} active={source === null}>
            全部
          </FilterPill>
          {ITEM_SOURCES.map((value) => (
            <FilterPill key={value} to={href({ source: value })} active={source === value}>
              {sourceLabel(value)}
            </FilterPill>
          ))}
        </FilterRow>
        <TagFilterRow
          topics={topics}
          topicId={topicId}
          tagId={tagId}
          // 未选主题时点标签仍然只写 tagId；已选主题再从别的组点标签，跟着标签换主题。
          href={(nextTopicId, nextTagId) =>
            href({ topicId: nextTagId === null || topicId !== null ? nextTopicId : null, tagId: nextTagId })
          }
        />
        {searching ? (
          <div className="flex flex-wrap gap-2 pt-1">
            <SearchChip q={q} clearHref={href({ q: "" })} />
          </div>
        ) : null}
      </div>

      {switching ? (
        <FeedSkeleton />
      ) : items.length === 0 && nextCursor === null ? (
        <div className="mt-1 lg:card">
          <EmptyState
            title={feedEmptyTitle(q, otherFiltered, "落选条目")}
            action={
              searching ? (
                <Link to={href({ q: "" })} className={buttonClass("secondary")}>
                  清除搜索
                </Link>
              ) : filtered ? (
                <Link to="/rejected" className={buttonClass("secondary")}>
                  清除筛选
                </Link>
              ) : (
                <Link to="/" className={buttonClass("primary")}>
                  去看情报
                </Link>
              )
            }
          >
            {searching
              ? "换一个关键词，或清除搜索。"
              : filtered
                ? "换一个原因、信源或标签试试。"
                : "被屏蔽、超出范围或点过 👎 的条目会出现在这里。"}
          </EmptyState>
        </div>
      ) : (
        <>
        <DayList
          items={items}
          badge={(item) => {
            const label = rejectionReasonLabel(item.rejectionReason);
            // 模型的拒绝细节（广告概率、无主题、分数差多少）直接跟在原因后面；
            // 屏蔽/超出范围/👎 的细节就是原因本身，不重复显示。
            const text = item.rejectionDetail && item.rejectionDetail !== label ? `${label} · ${item.rejectionDetail}` : label;
            return (
              <span
                title={text}
                className="inline-flex h-[22px] max-w-[28em] items-center truncate rounded-full bg-hot-soft px-2 text-[11.5px] font-medium text-hot"
              >
                {text}
              </span>
            );
          }}
          footer={(item) =>
            item.rejectionReason === "blocked" ? (
              <p className="text-right text-[12px] text-ink-4">被屏蔽的条目要先在后台停用对应的屏蔽规则。</p>
            ) : (
              <FeedbackForm
                itemId={item.id}
                upTitle="撤销落选，进入精选"
                downTitle="保持落选，记为点过 👎"
                upLabel="👍 救回"
                onSubmitted={(verdict) => handleFeedback(item, verdict)}
              />
            )
          }
        />
        <LoadMoreButton
          nextCursor={nextCursor}
          loading={loadingMore}
          error={loadMoreError}
          onLoadMore={() => void loadMore()}
        />
        </>
      )}
    </div>
  );
}
