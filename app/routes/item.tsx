import type { ReactNode } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, Form, isRouteErrorResponse, Link, redirect, useLoaderData, useRouteError } from "react-router";
import { getDatabase } from "../../src/server/database.ts";
import { readItemDetail, type FeedItemDetail } from "../../src/server/feed.ts";
import { FEEDBACK_REASON_MAX_LENGTH, parseFeedbackInput, saveFeedback } from "../../src/server/feedback.ts";
import { PhoneBar } from "../components/shell/SiteShell";
import { buttonClass } from "../components/ui/Controls";
import { ReadingLayout, RailSection } from "../components/ui/Page";
import { IconChevronLeft } from "../components/icons";
import { Engagement, ItemTags, collectionMethodLabel, conditionEntries, formatBeijingTime, sourceLabel } from "./feed-view";

export const meta: MetaFunction = () => [{ title: "条目详情 · Glean" }];

const REJECTION_LABELS: Record<string, string> = {
  blocked: "被屏蔽",
  disliked: "点过 👎",
  out_of_range: "超出范围",
  below_threshold: "未达标",
};

export async function loader({ params }: LoaderFunctionArgs) {
  const id = Number(params.id);
  // 非法编号和查无此条都按 404：对页面来说两者没有区别，不必暴露库里的编号规则。
  if (!Number.isInteger(id) || id <= 0) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });
  const item = readItemDetail(getDatabase(), id);
  if (!item) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });
  return { item };
}

/** 详情页的反馈提交：写入后回到本条详情，看到最新的反馈状态。 */
export async function action({ params, request }: ActionFunctionArgs) {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });

  const form = await request.formData();
  const parsed = parseFeedbackInput({
    verdict: form.get("verdict") ?? undefined,
    reason: form.get("reason") ?? undefined,
  });
  if (!parsed.ok) throw data({ error: "invalid_request", message: parsed.message }, { status: 400 });

  const result = saveFeedback(getDatabase(), id, parsed.value.verdict, parsed.value.reason);
  if (!result.ok) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });
  return redirect(`/items/${id}`);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-7 border-t border-line pt-5">
      <h2 className="text-[13px] font-semibold tracking-wide text-ink-2">{title}</h2>
      <div className="mt-2.5 text-[13.5px] leading-relaxed text-ink-3">{children}</div>
    </section>
  );
}

/** 全文和字幕可能很长：默认折叠，展开后限高滚动，避免整页被一段文本撑坏。 */
function LongText({ text, label }: { text: string | null; label: string }) {
  if (!text) return <p className="text-ink-4">暂无{label}</p>;
  return (
    <details className="well rounded-panel">
      <summary className="flex cursor-pointer select-none items-center justify-between gap-3 px-4 py-3 text-[13px] font-medium text-ink-2 [&::-webkit-details-marker]:hidden">
        <span>点击展开</span>
        <span className="text-[12px] font-normal text-ink-4">{text.length} 字</span>
      </summary>
      <div className="max-h-[70vh] overflow-y-auto whitespace-pre-wrap border-t border-line-soft px-4 py-4 text-[13.5px] leading-relaxed text-ink-2">
        {text}
      </div>
    </details>
  );
}

function FeedbackPanel({ item }: { item: FeedItemDetail }) {
  const feedback = item.feedback;
  return (
    <section className="mt-7 rounded-panel bg-surface-2 p-4 ring-1 ring-line">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-ink-2">你的反馈</h2>
        {feedback ? (
          <span className={`text-[12.5px] font-medium ${feedback.verdict === "up" ? "text-ok" : "text-hot"}`}>
            {feedback.verdict === "up" ? "👍 有用" : "👎 没用"}
          </span>
        ) : (
          <span className="text-[12px] text-ink-4">还没有反馈</span>
        )}
      </div>
      <p className="mt-1 text-[12.5px] leading-relaxed text-ink-4">
        {feedback
          ? feedback.reason
            ? `原因：${feedback.reason}`
            : "没有写原因。"
          : "点 👍 进入「值得读」，点 👎 归入落选列表；原因可以不填。"}
      </p>
      <Form method="post" className="mt-3 flex flex-wrap items-center gap-2">
        <input
          type="text"
          name="reason"
          maxLength={FEEDBACK_REASON_MAX_LENGTH}
          defaultValue={feedback?.reason ?? ""}
          placeholder="可选：一句原因"
          aria-label="反馈原因"
          className="h-9 min-w-[160px] flex-1 rounded-full bg-surface px-3 text-[13px] text-ink ring-1 ring-line-strong outline-none transition-shadow placeholder:text-ink-4 focus:ring-2 focus:ring-accent"
        />
        <span className="flex shrink-0 items-center gap-2">
          <button
            type="submit"
            name="verdict"
            value="up"
            aria-pressed={feedback?.verdict === "up"}
            className={buttonClass(feedback?.verdict === "up" ? "primary" : "secondary")}
          >
            👍 有用
          </button>
          <button
            type="submit"
            name="verdict"
            value="down"
            aria-pressed={feedback?.verdict === "down"}
            className={buttonClass(feedback?.verdict === "down" ? "primary" : "secondary")}
          >
            👎 没用
          </button>
        </span>
      </Form>
    </section>
  );
}

export default function Item() {
  const { item } = useLoaderData<typeof loader>();
  const publishedAt = formatBeijingTime(item.publishedAt);
  const conditions = conditionEntries(item.collectionConditions);

  return (
    <div className="pb-8">
      <PhoneBar back={{ to: "/", label: "新料" }} title={item.title} />

      <ReadingLayout
        aside={
          <>
            <RailSection title="信源">
              <div className="text-[14px] font-semibold leading-snug text-ink">{sourceLabel(item.source)}</div>
              <div className="mt-1 text-[12.5px] leading-relaxed text-ink-3">{item.author ?? "作者未知"}</div>
              <div className="mt-3 text-[12px] text-ink-4">发布时间</div>
              <time dateTime={item.publishedAt ?? undefined} className="mono mt-0.5 block text-[12.5px] text-ink-2">
                {publishedAt ?? "时间未知"}
              </time>
            </RailSection>

            <RailSection title="怎么找到的">
              <dl className="space-y-2 text-[12.5px]">
                <div>
                  <dt className="text-ink-4">采集方式</dt>
                  <dd className="mt-0.5 text-ink-2">{collectionMethodLabel(item.collectionMethod)}</dd>
                </div>
                <div>
                  <dt className="text-ink-4">搜索词</dt>
                  <dd className="mt-0.5 break-words text-ink-2">{item.searchTerm ?? "未记录"}</dd>
                </div>
                <div>
                  <dt className="text-ink-4">采集条件</dt>
                  <dd className="mt-1 flex flex-wrap gap-1.5">
                    {conditions.length ? (
                      conditions.map((entry) => (
                        <span key={entry.key} className="chip" title={entry.key}>
                          {entry.label}：{entry.value}
                        </span>
                      ))
                    ) : (
                      <span className="text-ink-4">未记录</span>
                    )}
                  </dd>
                </div>
              </dl>
            </RailSection>

            <RailSection title="标签">
              {item.tags.length ? <ItemTags tags={item.tags} /> : <p className="text-[12.5px] text-ink-4">没有标签</p>}
            </RailSection>

            <RailSection title="互动数据">
              {item.engagement && Object.keys(item.engagement).length ? (
                <Engagement data={item.engagement} />
              ) : (
                <p className="text-[12.5px] text-ink-4">没有互动数据</p>
              )}
            </RailSection>
          </>
        }
      >
        <Link
          to="/"
          className="hidden items-center gap-1.5 text-[13px] text-ink-3 transition-colors hover:text-ink lg:inline-flex"
        >
          <IconChevronLeft size={16} />
          返回新料
        </Link>

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px] text-ink-4 lg:mt-4">
          <span className="chip">{sourceLabel(item.source)}</span>
          {item.rejectionReason ? (
            <span className="chip text-hot">{REJECTION_LABELS[item.rejectionReason] ?? item.rejectionReason}</span>
          ) : null}
          <span>{item.author ? `作者：${item.author}` : "作者未知"}</span>
          <time dateTime={item.publishedAt ?? undefined} className="mono">
            {publishedAt ?? "时间未知"}
          </time>
        </div>

        <h1 className="mt-3 text-[25px] font-semibold leading-[1.38] tracking-tight text-ink lg:text-[29px]">
          {item.title}
        </h1>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <a href={item.url} target="_blank" rel="noopener noreferrer" className={buttonClass("primary")}>
            打开原文 ↗
          </a>
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="min-w-0 break-all text-[12.5px] text-ink-4 hover:text-accent"
          >
            {item.url}
          </a>
        </div>

        <section className="mt-6">
          <h2 className="text-[12px] font-semibold text-accent">简介</h2>
          {item.summary ? (
            <p className="mt-2 whitespace-pre-wrap text-[15.5px] leading-[1.8] text-ink">{item.summary}</p>
          ) : (
            <p className="mt-2 text-[13.5px] text-ink-4">暂无简介</p>
          )}
        </section>

        <FeedbackPanel item={item} />

        <Section title="全文">
          <LongText text={item.content} label="全文" />
        </Section>

        <Section title="字幕">
          <LongText text={item.transcript} label="字幕" />
        </Section>
      </ReadingLayout>
    </div>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;

  return (
    <div className="mx-auto max-w-[560px] py-16 lg:py-24">
      <div className="lg:card px-6 py-12 text-center">
        <p className="text-[12px] font-semibold tracking-[0.3em] text-accent">{notFound ? "404" : "出错了"}</p>
        <h1 className="mt-3 text-[22px] font-semibold tracking-tight text-ink">
          {notFound ? "找不到这条条目" : "页面没能打开"}
        </h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-3">
          {notFound ? "它可能已被删除，或者链接里的编号不对。" : "稍后再试，或者回到首页看看新料。"}
        </p>
        <Link to="/" className={`${buttonClass("primary")} mt-6`}>
          返回新料
        </Link>
      </div>
    </div>
  );
}
