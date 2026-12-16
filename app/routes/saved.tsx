import type { ActionFunctionArgs, MetaFunction } from "react-router";
import { data, Link, redirect, useLoaderData, useLocation, useNavigation } from "react-router";
import { getDatabase } from "../../src/server/database.ts";
import { readSavedFeed } from "../../src/server/feed.ts";
import { saveItemFormSubmission } from "../../src/server/item-actions.ts";
import { DayList, FeedSkeleton, LoadMoreButton, TopicBadge, usePagedFeed } from "../components/feed/Feed";
import { FeedbackForm } from "../components/feed/FeedbackForm";
import { PhoneBar } from "../components/shell/SiteShell";
import { buttonClass } from "../components/ui/Controls";
import { EmptyState } from "../components/ui/Page";
import { Wordmark } from "../components/Wordmark";

export const meta: MetaFunction = () => [
  { title: "稍后读 · Glean" },
  { name: "description", content: "收藏的条目，按采集日期分组，组内按采集时间从新到旧" },
];

export async function loader() {
  const page = readSavedFeed(getDatabase());
  return { items: page.items, nextCursor: page.nextCursor };
}

/** 收藏和反馈都提交到本页：收藏后条目留下或消失，反馈不改变收藏状态。 */
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const submission = saveItemFormSubmission(getDatabase(), Number(form.get("itemId")), form);
  if (!submission.ok) {
    throw data({ error: submission.error, message: submission.message }, { status: submission.status });
  }
  return redirect("/saved");
}

export default function Saved() {
  const { items: initialItems, nextCursor: initialNextCursor } = useLoaderData<typeof loader>();
  const { items, nextCursor, loadingMore, loadMoreError, loadMore, handleFeedback, handleBookmarkChange } = usePagedFeed({
    items: initialItems,
    nextCursor: initialNextCursor,
    query: { view: "saved" },
  });
  const location = useLocation();
  const navigation = useNavigation();
  const switching = navigation.state === "loading" && navigation.location?.pathname === location.pathname;

  return (
    <div className="pb-6">
      <PhoneBar
        leading={
          <Link to="/" aria-label="Glean 首页" className="flex h-11 items-center pl-2 pr-2">
            <Wordmark />
          </Link>
        }
        title="稍后读"
      />

      <header className="hidden items-end justify-between gap-4 pb-3 pt-1 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] tracking-tight text-ink">稍后读</h1>
          <p className="mt-1 text-[13px] text-ink-3">
            收藏的条目，按采集日期分组，组内按采集时间从新到旧，时间为北京时间。
          </p>
        </div>
        <span className="chip num shrink-0">{items.length} 条</span>
      </header>

      <div className="flex items-center justify-between py-2 lg:hidden">
        <p className="text-[12.5px] text-ink-4">按采集日期分组，组内按采集时间从新到旧 · 北京时间</p>
        <span className="num text-[12px] text-ink-4">{items.length} 条</span>
      </div>

      {switching ? (
        <FeedSkeleton />
      ) : items.length === 0 && nextCursor === null ? (
        <div className="mt-1 lg:card">
          <EmptyState
            title="还没有收藏"
            action={
              <Link to="/" className={buttonClass("primary")}>
                去看情报
              </Link>
            }
          >
            在情报、精选或详情页点收藏，条目会留在这里。
          </EmptyState>
        </div>
      ) : (
        <>
          <DayList
            items={items}
            onBookmarkChange={handleBookmarkChange}
            badge={(item) => <TopicBadge topicName={item.topicName} />}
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
