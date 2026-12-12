import type { ReactNode } from "react";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, isRouteErrorResponse, Link, useLoaderData, useRouteError } from "react-router";
import { getDatabase } from "../../src/server/database.ts";
import { readItemDetail } from "../../src/server/feed.ts";
import { ThemeSwitch } from "../components/shell/ThemeSwitch";
import { buttonClass } from "../components/ui/Controls";
import { Wordmark } from "../components/Wordmark";
import { Engagement, ItemTags, collectionMethodLabel, conditionEntries, formatBeijingTime, sourceLabel } from "./feed-view";

export const meta: MetaFunction = () => [{ title: "条目详情 · Glean" }];

export async function loader({ params }: LoaderFunctionArgs) {
  const id = Number(params.id);
  // 非法编号和查无此条都按 404：对页面来说两者没有区别，不必暴露库里的编号规则。
  if (!Number.isInteger(id) || id <= 0) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });
  const item = readItemDetail(getDatabase(), id);
  if (!item) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });
  return { item };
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

          {item.feedback ? (
            <Section title="你的反馈">
              <p>
                <span className={item.feedback.verdict === "up" ? "text-ok" : "text-hot"}>
                  {item.feedback.verdict === "up" ? "👍 有用" : "👎 没用"}
                </span>
                {item.feedback.reason ? <span className="text-ink-3">：{item.feedback.reason}</span> : null}
              </p>
            </Section>
          ) : null}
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
