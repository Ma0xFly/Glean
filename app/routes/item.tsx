import type { ReactNode } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, Form, isRouteErrorResponse, Link, redirect, useLoaderData, useRouteError } from "react-router";
import { getDatabase } from "../../src/server/database.ts";
import { readItemDetail } from "../../src/server/feed.ts";
import { FEEDBACK_REASON_MAX_LENGTH, parseFeedbackInput, saveFeedback } from "../../src/server/feedback.ts";
import { ThemeSwitch } from "../components/shell/ThemeSwitch";
import { buttonClass } from "../components/ui/Controls";
import { Wordmark } from "../components/Wordmark";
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
    <section className="mt-6 border-t border-line pt-5">
      <h2 className="text-[13px] font-semibold tracking-wide text-ink-2">{title}</h2>
      <div className="mt-2.5 text-[13.5px] leading-relaxed text-ink-3">{children}</div>
    </section>
  );
}

/** 全文和字幕可能很长：默认折叠，展开后限高滚动，避免整页被一段文本撑坏。 */
function LongText({ text, label }: { text: string | null; label: string }) {
  if (!text) return <p className="text-ink-4">暂无{label}</p>;
  return (
    <details className="well rounded-control">
      <summary className="cursor-pointer select-none px-4 py-3 text-[13px] font-medium text-ink-2">
        {label}（{text.length} 字），点击展开
      </summary>
      <div className="max-h-[70vh] overflow-y-auto whitespace-pre-wrap px-4 pb-4 text-[13.5px] leading-relaxed text-ink-2">
        {text}
      </div>
    </details>
  );
}

export default function Item() {
  const { item } = useLoaderData<typeof loader>();
  const publishedAt = formatBeijingTime(item.publishedAt);
  const conditions = conditionEntries(item.collectionConditions);

  return (
    <div className="min-h-dvh bg-bg">
      <header className="mx-auto flex w-full max-w-[860px] items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <Link to="/" aria-label="Glean 首页">
          <Wordmark />
        </Link>
        <div className="flex items-center gap-2">
          <ThemeSwitch />
          <Link to="/" className={buttonClass("secondary")}>
            返回新料
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[860px] px-4 pb-20 sm:px-6">
        <nav aria-label="面包屑" className="pt-4 text-[12.5px] text-ink-4">
          <Link to="/" className="hover:text-ink">
            新料
          </Link>
          <span className="mx-1.5">/</span>
          <span>条目详情</span>
        </nav>

        <article className="card mt-3 px-5 py-6 sm:px-7">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12px] text-ink-4">
            <span className="chip">{sourceLabel(item.source)}</span>
            {item.rejectionReason ? (
              <span className="chip text-hot">{REJECTION_LABELS[item.rejectionReason] ?? item.rejectionReason}</span>
            ) : null}
            <span>{item.author ? `作者：${item.author}` : "作者未知"}</span>
            <span className="num">{publishedAt ? `${publishedAt}（北京时间）` : "时间未知"}</span>
          </div>

          <h1 className="mt-3 text-[24px] font-semibold leading-tight tracking-tight text-ink sm:text-[28px]">
            {item.title}
          </h1>

          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className={`${buttonClass("primary")} shrink-0`}
            >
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

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-5">
            <ItemTags tags={item.tags} />
            <Engagement data={item.engagement} />
          </div>

          <Section title="怎么找到的">
            <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[88px_minmax(0,1fr)]">
              <dt className="text-ink-4">信源</dt>
              <dd className="text-ink-2">{sourceLabel(item.source)}</dd>
              <dt className="text-ink-4">采集方式</dt>
              <dd className="text-ink-2">{collectionMethodLabel(item.collectionMethod)}</dd>
              <dt className="text-ink-4">搜索词</dt>
              <dd className="text-ink-2">{item.searchTerm ?? "未记录"}</dd>
              <dt className="text-ink-4">采集条件</dt>
              <dd className="flex flex-wrap gap-1.5">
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
            </dl>
          </Section>

          <Section title="简介">
            {item.summary ? (
              <p className="whitespace-pre-wrap">{item.summary}</p>
            ) : (
              <p className="text-ink-4">暂无简介</p>
            )}
          </Section>

          <Section title="全文">
            <LongText text={item.content} label="全文" />
          </Section>

          <Section title="字幕">
            <LongText text={item.transcript} label="字幕" />
          </Section>

          <Section title="你的反馈">
            <p>
              {item.feedback ? (
                <>
                  <span className={item.feedback.verdict === "up" ? "text-ok" : "text-hot"}>
                    {item.feedback.verdict === "up" ? "👍 有用" : "👎 没用"}
                  </span>
                  <span className="text-ink-3">
                    {item.feedback.reason ? `：${item.feedback.reason}` : "（没写原因）"}
                  </span>
                </>
              ) : (
                <span className="text-ink-4">还没有反馈。点 👍 进入「值得读」，点 👎 归入落选列表。</span>
              )}
            </p>
            {/* 两个按钮共用一句可选原因；禁用 JS 时表单直接 POST 到当前路由，由 action 重定向回来。 */}
            <Form method="post" className="mt-3 flex flex-wrap items-center gap-2">
              <input
                type="text"
                name="reason"
                maxLength={FEEDBACK_REASON_MAX_LENGTH}
                defaultValue={item.feedback?.reason ?? ""}
                placeholder="可选：一句原因"
                aria-label="反馈原因"
                className="h-9 min-w-[160px] flex-1 rounded-control bg-surface px-3 text-[13px] text-ink ring-1 ring-line-strong outline-none transition-shadow placeholder:text-ink-4 focus:ring-2 focus:ring-accent"
              />
              <span className="flex shrink-0 items-center gap-2">
                <button
                  type="submit"
                  name="verdict"
                  value="up"
                  aria-pressed={item.feedback?.verdict === "up"}
                  className={buttonClass(item.feedback?.verdict === "up" ? "primary" : "secondary")}
                >
                  👍 有用
                </button>
                <button
                  type="submit"
                  name="verdict"
                  value="down"
                  aria-pressed={item.feedback?.verdict === "down"}
                  className={buttonClass(item.feedback?.verdict === "down" ? "primary" : "secondary")}
                >
                  👎 没用
                </button>
              </span>
            </Form>
          </Section>
        </article>
      </main>
    </div>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;

  return (
    <div className="min-h-dvh bg-bg">
      <main className="mx-auto w-full max-w-[720px] px-4 py-16 sm:px-6">
        <div className="card px-6 py-12 text-center">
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
      </main>
    </div>
  );
}
