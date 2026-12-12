import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, Form, Link, redirect, useLoaderData, useRouteLoaderData } from "react-router";
import { useState } from "react";
import { getDatabase } from "../../src/server/database.ts";
import { readFeed } from "../../src/server/feed.ts";
import { FEEDBACK_REASON_MAX_LENGTH, parseFeedbackInput, saveFeedback } from "../../src/server/feedback.ts";
import {
  ActiveFilterChips,
  DayList,
  FeedFilterSheet,
  FeedFilters,
} from "../components/feed/Feed";
import { FilterBarButton, PhoneBar } from "../components/shell/SiteShell";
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
  const db = getDatabase();
  return {
    topicId,
    tagId,
    items: readFeed(db, { topicId, tagId }),
  };
}

/**
 * 新料页的反馈提交。表单默认提交到当前地址（含筛选参数），所以这里按请求地址重定向，
 * 提交后仍停在原来的主题/标签筛选上；业务规则统一交给 saveFeedback，接口和页面只写一份。
 */
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const itemId = Number(form.get("itemId"));
  const parsed = parseFeedbackInput({
    verdict: form.get("verdict") ?? undefined,
    reason: form.get("reason") ?? undefined,
  });
  if (!Number.isInteger(itemId) || itemId <= 0 || !parsed.ok) {
    throw data(
      { error: "invalid_request", message: parsed.ok ? "itemId 不合法" : parsed.message },
      { status: 400 },
    );
  }

  const result = saveFeedback(getDatabase(), itemId, parsed.value.verdict, parsed.value.reason);
  if (!result.ok) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });

  // React Router 给 index 路由的表单地址会附加 ?index；去掉它但保留筛选参数，
  // 这样提交后地址栏和原来一致，不会越积越多。
  const params = new URLSearchParams(new URL(request.url).searchParams);
  params.delete("index");
  const search = params.toString();
  return redirect(search ? `/?${search}` : "/");
}

const QUIET_BUTTON =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface px-3 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-ink-4 hover:text-ink active:scale-[0.98]";

/**
 * 浏览优先：反馈收在一个「反馈」折叠入口里，点开才有原因和 👍 👎。
 * 浏览器禁用 JS 时 details 仍然能展开，表单会 POST 到当前路由。
 */
function FeedbackForm({ itemId }: { itemId: number }) {
  return (
    <details className="mt-2">
      <summary className="ml-auto flex w-fit cursor-pointer list-none items-center rounded-full px-2 py-1 text-[12px] text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink-2 [&::-webkit-details-marker]:hidden">
        反馈
      </summary>
      <Form method="post" className="mt-2 flex flex-wrap items-center gap-2 rounded-tile bg-bg-sunk/50 p-2 ring-1 ring-line-soft">
        <input type="hidden" name="itemId" value={itemId} />
        <input
          type="text"
          name="reason"
          maxLength={FEEDBACK_REASON_MAX_LENGTH}
          placeholder="可选：一句原因"
          aria-label="反馈原因"
          className="h-8 min-w-[140px] flex-1 rounded-full bg-surface px-3 text-[12.5px] text-ink ring-1 ring-line-strong outline-none transition-shadow placeholder:text-ink-4 focus:ring-2 focus:ring-accent"
        />
        <button type="submit" name="verdict" value="up" className={QUIET_BUTTON} title="离开新料，进入值得读">
          👍 有用
        </button>
        <button type="submit" name="verdict" value="down" className={QUIET_BUTTON} title="离开新料，归入落选列表">
          👎 没用
        </button>
      </Form>
    </details>
  );
}

export default function Home() {
  const { items, topicId, tagId } = useLoaderData<typeof loader>();
  // 主题列表在根路由已经读过；首页只取条目，避免每次筛选都再查一遍主题和标签。
  const topics = useRouteLoaderData<typeof rootLoader>("root")?.topics ?? [];
  const [sheetOpen, setSheetOpen] = useState(false);
  const filtered = topicId !== null || tagId !== null;

  return (
    <div className="pb-6">
      <PhoneBar
        leading={
          <Link to="/" aria-label="Glean 首页" className="flex h-11 items-center pl-2 pr-2">
            <Wordmark />
          </Link>
        }
        title="新料"
        actions={<FilterBarButton active={filtered} expanded={sheetOpen} onClick={() => setSheetOpen(true)} />}
      />
      <FeedFilterSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        topics={topics}
        topicId={topicId}
        tagId={tagId}
      />

      <header className="hidden items-end justify-between gap-4 pb-3 pt-1 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] tracking-tight text-ink">新料</h1>
          <p className="mt-1 text-[13px] text-ink-3">按发布时间从新到旧，时间为北京时间。</p>
        </div>
        <span className="chip num shrink-0">{items.length} 条</span>
      </header>

      <div className="hidden lg:block">
        <FeedFilters topics={topics} topicId={topicId} tagId={tagId} />
      </div>

      <div className="flex items-center justify-between py-2 lg:hidden">
        <p className="text-[12.5px] text-ink-4">按发布时间从新到旧 · 北京时间</p>
        <span className="num text-[12px] text-ink-4">{items.length} 条</span>
      </div>

      <ActiveFilterChips topics={topics} topicId={topicId} tagId={tagId} />

      {items.length === 0 ? (
        <div className="mt-1 lg:card">
          <EmptyState
            title={filtered ? "当前筛选下还没有新料" : "还没有新料"}
            action={
              filtered ? (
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
            {filtered ? "换一个主题或标签试试。" : "采集脚本推送后，条目会按发布时间出现在这里。"}
          </EmptyState>
        </div>
      ) : (
        <DayList items={items} footer={(item) => <FeedbackForm itemId={item.id} />} />
      )}
    </div>
  );
}
