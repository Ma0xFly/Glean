import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, Link, redirect, useLoaderData, useLocation, useNavigation, useRouteLoaderData } from "react-router";
import { useState } from "react";
import { getDatabase } from "../../src/server/database.ts";
import { normalizeSearchQuery, readWorthFeed } from "../../src/server/feed.ts";
import { saveItemFormSubmission } from "../../src/server/item-actions.ts";
import { readModelSettings } from "../../src/server/model-settings.ts";
import {
  ActiveFilterChips,
  DayList,
  FeedFilterSheet,
  FeedFilters,
  FeedSkeleton,
  LoadMoreButton,
  SearchForm,
  TopicBadge,
  feedEmptyTitle,
  feedHref,
  usePagedFeed,
} from "../components/feed/Feed";
import { FeedbackForm } from "../components/feed/FeedbackForm";
import { FilterBarButton, PhoneBar, SearchBarButton } from "../components/shell/SiteShell";
import { buttonClass } from "../components/ui/Controls";
import { EmptyState } from "../components/ui/Page";
import { Wordmark } from "../components/Wordmark";
import type { loader as rootLoader } from "../root";

export const meta: MetaFunction = () => [
  { title: "精选 · Glean" },
  { name: "description", content: "排序分达到精选门槛或你点过 👍 的条目，按采集日期分组，组内按排序分从高到低排列" },
];

/** 页面容错：筛选参数不合法时按未筛选处理，避免一条坏链接把页面变成 500。 */
function optionalId(value: string | null): number | null {
  if (!value) return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const topicId = optionalId(url.searchParams.get("topicId"));
  const tagId = optionalId(url.searchParams.get("tagId"));
  const q = normalizeSearchQuery(url.searchParams.get("q"));
  const db = getDatabase();
  // 门槛也要显示在页面上，和列表筛选读同一份当前设置。
  const pickMinScore = readModelSettings(db).pickMinScore;
  const page = readWorthFeed(db, { topicId, tagId, q });
  return {
    topicId,
    tagId,
    q,
    pickMinScore,
    items: page.items,
    nextCursor: page.nextCursor,
  };
}

/** 反馈后回到本页；保留筛选参数，去掉 React Router 给 index 路由附加的 index。 */
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const submission = saveItemFormSubmission(getDatabase(), Number(form.get("itemId")), form);
  if (!submission.ok) {
    throw data({ error: submission.error, message: submission.message }, { status: submission.status });
  }

  const params = new URLSearchParams(new URL(request.url).searchParams);
  params.delete("index");
  const search = params.toString();
  return redirect(search ? `/worth?${search}` : "/worth");
}

export default function Worth() {
  const {
    items: initialItems,
    nextCursor: initialNextCursor,
    topicId,
    tagId,
    q,
    pickMinScore,
  } = useLoaderData<typeof loader>();
  const topics = useRouteLoaderData<typeof rootLoader>("root")?.topics ?? [];
  const { items, nextCursor, loadingMore, loadMoreError, loadMore, handleFeedback } = usePagedFeed({
    items: initialItems,
    nextCursor: initialNextCursor,
    query: { view: "liked", topicId, tagId, q },
  });
  const [sheetOpen, setSheetOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const location = useLocation();
  const navigation = useNavigation();
  const switching = navigation.state === "loading" && navigation.location?.pathname === location.pathname;
  const filtered = topicId !== null || tagId !== null;
  const searching = q !== "";

  return (
    <div className="pb-6">
      <PhoneBar
        leading={
          <Link to="/" aria-label="Glean 首页" className="flex h-11 items-center pl-2 pr-2">
            <Wordmark />
          </Link>
        }
        title="精选"
        actions={
          <>
            <SearchBarButton active={searching} expanded={searchOpen} onClick={() => setSearchOpen((open) => !open)} />
            <FilterBarButton active={filtered} expanded={sheetOpen} onClick={() => setSheetOpen(true)} />
          </>
        }
      />
      {searchOpen ? (
        <SearchForm
          q={q}
          basePath="/worth"
          hidden={{ topicId, tagId }}
          autoFocus
          onSubmit={() => setSearchOpen(false)}
          className="w-full py-2 lg:hidden"
        />
      ) : null}
      <FeedFilterSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        topics={topics}
        topicId={topicId}
        tagId={tagId}
        basePath="/worth"
        q={q}
      />

      <header className="hidden items-end justify-between gap-4 pb-3 pt-1 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] tracking-tight text-ink">精选</h1>
          <p className="mt-1 text-[13px] text-ink-3">
            排序分达到 {pickMinScore} 分或你点过 👍 的条目，按采集日期分组，组内按排序分从高到低；评分占七成、新鲜度占三成。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <SearchForm q={q} basePath="/worth" hidden={{ topicId, tagId }} className="w-[220px]" />
          <span className="chip num shrink-0">{items.length} 条</span>
        </div>
      </header>

      <div className="hidden lg:block">
        <FeedFilters topics={topics} topicId={topicId} tagId={tagId} basePath="/worth" q={q} />
      </div>

      <div className="flex items-center justify-between py-2 lg:hidden">
        <p className="text-[12.5px] text-ink-4">按采集日期分组，组内按排序分从高到低 · 北京时间</p>
        <span className="num text-[12px] text-ink-4">{items.length} 条</span>
      </div>

      <ActiveFilterChips topics={topics} topicId={topicId} tagId={tagId} basePath="/worth" q={q} />

      {switching ? (
        <FeedSkeleton />
      ) : items.length === 0 && nextCursor === null ? (
        <div className="mt-1 lg:card">
          <EmptyState
            title={feedEmptyTitle(q, filtered, "精选")}
            action={
              searching ? (
                <Link to={feedHref(topicId, tagId, "/worth")} className={buttonClass("secondary")}>
                  清除搜索
                </Link>
              ) : filtered ? (
                <Link to="/worth" className={buttonClass("secondary")}>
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
                ? "换一个主题或标签试试。"
                : `排序分达到 ${pickMinScore} 分或你点过 👍 的条目会出现在这里。`}
          </EmptyState>
        </div>
      ) : (
        <>
          <DayList
            items={items}
            badge={(item) => <TopicBadge topicName={item.topicName} />}
            footer={(item) => (
              <FeedbackForm
                itemId={item.id}
                upTitle="留在精选"
                downTitle="离开精选，归入落选列表"
                onSubmitted={(verdict) => handleFeedback(item, verdict)}
              />
            )}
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
