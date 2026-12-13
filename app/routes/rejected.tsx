import type { ReactNode } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, Form, Link, redirect, useLoaderData, useRouteLoaderData } from "react-router";
import { getDatabase } from "../../src/server/database.ts";
import {
  ITEM_SOURCES,
  REJECTION_REASONS,
  parseEnumParam,
  readRejectedFeed,
  type ItemSource,
  type RejectionReason,
} from "../../src/server/feed.ts";
import { FEEDBACK_REASON_MAX_LENGTH, saveFeedbackSubmission } from "../../src/server/feedback.ts";
import { DayList, FilterPill } from "../components/feed/Feed";
import { PhoneBar } from "../components/shell/SiteShell";
import { buttonClass, quietButtonClass } from "../components/ui/Controls";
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
  const tagIdParam = Number(url.searchParams.get("tagId"));
  const tagId = Number.isInteger(tagIdParam) && tagIdParam > 0 ? tagIdParam : null;
  const parsedReason = parseEnumParam(url.searchParams.get("reason") ?? undefined, REJECTION_REASONS);
  const parsedSource = parseEnumParam(url.searchParams.get("source") ?? undefined, ITEM_SOURCES);
  const reason = parsedReason.ok ? parsedReason.value : null;
  const source = parsedSource.ok ? parsedSource.value : null;
  return {
    tagId,
    reason,
    source,
    items: readRejectedFeed(getDatabase(), { topicId: null, tagId, reason, source }),
  };
}

/** 提交后回到原来的筛选结果；index 参数是 React Router 附加的，不能越积越多。 */
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const submission = saveFeedbackSubmission(getDatabase(), Number(form.get("itemId")), form);
  if (!submission.ok) {
    throw data({ error: submission.error, message: submission.message }, { status: submission.status });
  }

  const params = new URLSearchParams(new URL(request.url).searchParams);
  params.delete("index");
  const search = params.toString();
  return redirect(search ? `/rejected?${search}` : "/rejected");
}

interface HrefFilter {
  reason: RejectionReason | null;
  source: ItemSource | null;
  tagId: number | null;
}

/** 每个筛选链接都带上另外两组条件，点一个不会把别的筛选清掉。 */
function rejectedHref(filter: HrefFilter): string {
  const params = new URLSearchParams();
  if (filter.reason !== null) params.set("reason", filter.reason);
  if (filter.source !== null) params.set("source", filter.source);
  if (filter.tagId !== null) params.set("tagId", String(filter.tagId));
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

/** 和首页一样收进折叠入口：默认安静，点开才能写反馈和原因。 */
function RescueForm({ itemId }: { itemId: number }) {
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
        <button type="submit" name="verdict" value="up" className={quietButtonClass} title="撤销落选，进入值得读">
          👍 救回
        </button>
        <button type="submit" name="verdict" value="down" className={quietButtonClass} title="保持落选，记为点过 👎">
          👎 没用
        </button>
      </Form>
    </details>
  );
}

export default function Rejected() {
  const { items, reason, source, tagId } = useLoaderData<typeof loader>();
  const topics = useRouteLoaderData<typeof rootLoader>("root")?.topics ?? [];
  const filtered = reason !== null || source !== null || tagId !== null;
  const href = (patch: Partial<HrefFilter>): string => rejectedHref({ reason, source, tagId, ...patch });
  const tags = topics.flatMap((topic) => topic.tags.map((tag) => ({ ...tag, topicName: topic.name })));

  return (
    <div className="pb-6">
      <PhoneBar
        leading={
          <Link to="/" aria-label="Glean 首页" className="flex h-11 items-center pl-2 pr-2">
            <Wordmark />
          </Link>
        }
        title="落选"
      />

      <header className="hidden items-end justify-between gap-4 pb-3 pt-1 lg:flex">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.3] tracking-tight text-ink">落选</h1>
          <p className="mt-1 text-[13px] text-ink-3">没进信息流的条目和原因；反馈 👍 可以救回「值得读」。</p>
        </div>
        <span className="chip num shrink-0">{items.length} 条</span>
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
        <FilterRow label="标签">
          <FilterPill to={href({ tagId: null })} active={tagId === null}>
            全部标签
          </FilterPill>
          {tags.map((tag) => (
            <FilterPill key={tag.id} to={href({ tagId: tag.id })} active={tagId === tag.id}>
              {tag.topicName} · {tag.name}
            </FilterPill>
          ))}
        </FilterRow>
      </div>

      {items.length === 0 ? (
        <div className="mt-1 lg:card">
          <EmptyState
            title={filtered ? "当前筛选下还没有落选条目" : "还没有落选条目"}
            action={
              filtered ? (
                <Link to="/rejected" className={buttonClass("secondary")}>
                  清除筛选
                </Link>
              ) : (
                <Link to="/" className={buttonClass("primary")}>
                  去看新料
                </Link>
              )
            }
          >
            {filtered ? "换一个原因、信源或标签试试。" : "被屏蔽、超出范围或点过 👎 的条目会出现在这里。"}
          </EmptyState>
        </div>
      ) : (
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
              <p className="mt-2 text-right text-[12px] text-ink-4">被屏蔽的条目要先在后台停用对应的屏蔽规则。</p>
            ) : (
              <RescueForm itemId={item.id} />
            )
          }
        />
      )}
    </div>
  );
}
