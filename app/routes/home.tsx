import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, Link, redirect, useLoaderData, useLocation, useNavigation, useRouteLoaderData } from "react-router";
import { useState } from "react";
import { getDatabase } from "../../src/server/database.ts";
import { normalizeSearchQuery, readFeed } from "../../src/server/feed.ts";
import { saveItemFormSubmission } from "../../src/server/item-actions.ts";
import {
  ActiveFilterChips,
  DayList,
  FeedFilterSheet,
  FeedFilters,
  FeedSkeleton,
  LoadMoreButton,
  SearchForm,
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
  { title: "Glean" },
  { name: "description", content: "个人情报站" },
];

/** 页面容错：筛选参数不合法时按未筛选处理，避免一条坏链接把首页变成 500。 */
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
  const page = readFeed(db, { topicId, tagId, q });
  return {
    topicId,
    tagId,
    q,
    items: page.items,
    nextCursor: page.nextCursor,
  };
}

/**
 * 情报页的反馈和收藏提交。表单默认提交到当前地址（含筛选参数），所以这里按请求地址重定向，
 * 提交后仍停在原来的主题/标签筛选上；写入规则统一交给 saveItemFormSubmission，四个页面只写一份。
 */
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const submission = saveItemFormSubmission(getDatabase(), Number(form.get("itemId")), form);
  if (!submission.ok) {
    throw data({ error: submission.error, message: submission.message }, { status: submission.status });
  }

  // React Router 给 index 路由的表单地址会附加 ?index；去掉它但保留筛选参数，
  // 这样提交后地址栏和原来一致，不会越积越多。
  const params = new URLSearchParams(new URL(request.url).searchParams);
  params.delete("index");
  const search = params.toString();
  return redirect(search ? `/?${search}` : "/");
}


export default function Home() {
  const {
    items: initialItems,
    nextCursor: initialNextCursor,
    topicId,
    tagId,
    q,
  } = useLoaderData<typeof loader>();
  // 主题列表在根路由已经读过；首页只取条目，避免每次筛选都再查一遍主题和标签。
  const topics = useRouteLoaderData<typeof rootLoader>("root")?.topics ?? [];
  const { items, nextCursor, loadingMore, loadMoreError, loadMore, handleFeedback } = usePagedFeed({
    items: initialItems,
    nextCursor: initialNextCursor,
    query: { view: "fresh", topicId, tagId, q },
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
        title="情报"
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
          basePath="/"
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
        q={q}
      />

      <header className="hidden items-end justify-between gap-4 pb-3 pt-1 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] tracking-tight text-ink">情报</h1>
          <p className="mt-1 text-[13px] text-ink-3">按采集日期分组，组内按采集时间从新到旧，时间为北京时间。</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <SearchForm q={q} basePath="/" hidden={{ topicId, tagId }} className="w-[220px]" />
          <span className="chip num shrink-0">{items.length} 条</span>
        </div>
      </header>

      <div className="hidden lg:block">
        <FeedFilters topics={topics} topicId={topicId} tagId={tagId} q={q} />
      </div>

      <div className="flex items-center justify-between py-2 lg:hidden">
        <p className="text-[12.5px] text-ink-4">按采集日期分组，组内按采集时间从新到旧 · 北京时间</p>
        <span className="num text-[12px] text-ink-4">{items.length} 条</span>
      </div>

      <ActiveFilterChips topics={topics} topicId={topicId} tagId={tagId} q={q} />

      {switching ? (
        <FeedSkeleton />
      ) : items.length === 0 && nextCursor === null ? (
        <div className="mt-1 lg:card">
          <EmptyState
            title={feedEmptyTitle(q, filtered, "情报")}
            action={
              searching ? (
                <Link to={feedHref(topicId, tagId, "/")} className={buttonClass("secondary")}>
                  清除搜索
                </Link>
              ) : filtered ? (
                <Link to="/" className={buttonClass("secondary")}>
                  清除筛选
                </Link>
              ) : (
                <Link to="/submit" className={buttonClass("primary")}>
                  手动添加一条
                </Link>
              )
            }
          >
            {searching
              ? "换一个关键词，或清除搜索。"
              : filtered
                ? "换一个主题或标签试试。"
                : "采集脚本推送后，条目会按采集日期出现在这里。"}
          </EmptyState>
        </div>
      ) : (
        <>
          <DayList
            items={items}
            footer={(item) => (
              <FeedbackForm
                itemId={item.id}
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
