import type { ReactNode } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, Form, isRouteErrorResponse, Link, redirect, useLoaderData, useRouteError } from "react-router";
import { getDatabase } from "../../src/server/database.ts";
import { readItemDetail, type FeedItemDetail } from "../../src/server/feed.ts";
import { FEEDBACK_REASON_MAX_LENGTH } from "../../src/server/feedback.ts";
import { saveItemFormSubmission } from "../../src/server/item-actions.ts";
import { probabilityText } from "../../src/server/model-verdict.ts";
import { markItemRead } from "../../src/server/reads.ts";
import { BookmarkButton } from "../components/feed/BookmarkButton";
import { PhoneBar } from "../components/shell/SiteShell";
import { buttonClass } from "../components/ui/Controls";
import { ReadingLayout, RailSection } from "../components/ui/Page";
import { IconChevronLeft } from "../components/icons";
import {
  Engagement,
  ItemTags,
  collectionMethodLabel,
  conditionEntries,
  formatBeijingTime,
  rejectionReasonLabel,
  scorePercent,
  sourceLabel,
} from "./feed-view";

export const meta: MetaFunction = () => [{ title: "条目详情 · Glean" }];

export async function loader({ params }: LoaderFunctionArgs) {
  const id = Number(params.id);
  // 非法编号和查无此条都按 404：对页面来说两者没有区别，不必暴露库里的编号规则。
  if (!Number.isInteger(id) || id <= 0) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });
  const db = getDatabase();
  // 详情页是「看过」的入口：先标已读再读详情，返回的 item.read 才是 true。
  if (!markItemRead(db, id).ok) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });
  const item = readItemDetail(db, id);
  if (!item) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });
  return { item };
}

/** 详情页的反馈提交：写入后回到本条详情，看到最新的反馈状态。 */
export async function action({ params, request }: ActionFunctionArgs) {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) throw data({ error: "not_found", message: "条目不存在" }, { status: 404 });

  const form = await request.formData();
  const submission = saveItemFormSubmission(getDatabase(), id, form);
  if (!submission.ok) {
    throw data({ error: submission.error, message: submission.message }, { status: submission.status });
  }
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

/** 推荐理由和原文简介都是一段正文；没内容时用各自的占位文案。 */
function TextSection({ title, text, missing }: { title: string; text: string | null; missing: string }) {
  return (
    <section className="mt-6">
      <h2 className="text-[12px] font-semibold text-accent">{title}</h2>
      {text ? (
        <p className="mt-2 whitespace-pre-wrap text-[15.5px] leading-[1.8] text-ink">{text}</p>
      ) : (
        <p className="mt-2 text-[13.5px] text-ink-4">{missing}</p>
      )}
    </section>
  );
}

/**
 * 详情页的模型判断区块：初筛三项、打分、当前达标线和排序分。
 * 用当前设置解释库里的判断，所以改完达标线再打开本页就能看到新的通过状态。
 */
function ModelSection({ item }: { item: FeedItemDetail }) {
  const { screening, judgment, threshold } = item;
  const percent = scorePercent(item.score);
  const topicKey = screening?.topicId == null ? "none" : `topic:${screening.topicId}`;
  const topicProbability = screening ? screening.topicProbabilities[topicKey] : undefined;

  return (
    <Section title="模型判断">
      {!screening ? (
        <p className="text-ink-4">模型判断还没完成。</p>
      ) : (
        <dl className="space-y-2.5">
          <div>
            <dt className="text-[12px] text-ink-4">是否广告</dt>
            <dd className="mt-0.5 text-ink-2">
              概率 {probabilityText(screening.isAd)}
              <span className="ml-2 text-[12px] text-ink-4">
                （{screening.isAd < threshold.isAdMax ? "低于阈值，通过" : "达到阈值，落选"}）
              </span>
            </dd>
          </div>
          <div>
            <dt className="text-[12px] text-ink-4">是否含可操作步骤</dt>
            <dd className="mt-0.5 text-ink-2">概率 {probabilityText(screening.hasActionableSteps)}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-ink-4">所属主题</dt>
            <dd className="mt-0.5 text-ink-2">
              {screening.topicId === null ? "都不属于" : screening.topicName ?? `主题 ${screening.topicId}`}
              {topicProbability !== undefined ? (
                <span className="ml-2 text-[12px] text-ink-4">
                  （概率 {probabilityText(topicProbability)}，置信度 {probabilityText(screening.topicConfidence)}）
                </span>
              ) : null}
            </dd>
          </div>
          <div className="text-[12px] leading-relaxed text-ink-4">
            初筛提示词 v{screening.promptVersion} · 画像版本 {screening.interestProfilesVersion} · 模型{" "}
            {screening.model} · {formatBeijingTime(screening.judgedAt) ?? screening.judgedAt}
          </div>
        </dl>
      )}

      {judgment ? (
        <div className="mt-5 border-t border-line-soft pt-4">
          <dl className="space-y-2.5">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <div>
                <dt className="text-[12px] text-ink-4">贴合兴趣</dt>
                <dd className="num mt-0.5 text-[15px] font-semibold text-ink">{judgment.interestFit} / 3</dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-4">可照做</dt>
                <dd className="num mt-0.5 text-[15px] font-semibold text-ink">{judgment.actionability} / 3</dd>
              </div>
            </div>
            <div>
              <dt className="text-[12px] text-ink-4">理由</dt>
              <dd className="mt-0.5 whitespace-pre-wrap text-ink-2">{judgment.reason}</dd>
            </div>
            <div>
              <dt className="text-[12px] text-ink-4">要点</dt>
              <dd className="mt-0.5 whitespace-pre-wrap text-ink-2">
                {judgment.highlights || <span className="text-ink-4">没有要点</span>}
              </dd>
            </div>
            <div className="text-[12px] leading-relaxed text-ink-4">
              打分提示词 v{judgment.promptVersion} · 画像版本 {judgment.interestProfileVersion} · 模型{" "}
              {judgment.model} · {formatBeijingTime(judgment.judgedAt) ?? judgment.judgedAt}
            </div>
          </dl>
        </div>
      ) : screening ? (
        <p className="mt-4 text-[12.5px] text-ink-4">
          {item.modelRejected ? "初筛没有通过，因此没有打分。" : "打分还没完成。"}
        </p>
      ) : null}

      <div className="mt-5 rounded-tile bg-bg-sunk/60 px-3 py-2.5 text-[12.5px] leading-relaxed text-ink-3 ring-1 ring-line-soft">
        <p>
          当前达标线：广告概率 &lt; <span className="num">{threshold.isAdMax}</span>、贴合兴趣 ≥{" "}
          <span className="num">{threshold.fitMin}</span>、可照做 ≥ <span className="num">{threshold.actionableMin}</span>
          。本条
          <span className={`ml-1 font-medium ${threshold.passed ? "text-ok" : "text-hot"}`}>
            {threshold.passed ? "已达标" : "未达标"}
          </span>
          {percent === null ? (
            <>，还没有打分。</>
          ) : (
            <>
              ，排序分 <span className="num">{percent} / 100</span>。
            </>
          )}
        </p>
        {item.rejectionDetail ? <p className="mt-1 text-hot">落选原因：{item.rejectionDetail}</p> : null}
      </div>
    </Section>
  );
}

function FeedbackPanel({ item }: { item: FeedItemDetail }) {
  const feedback = item.feedback;
  return (
    <section className="mt-7 rounded-panel bg-surface-2 p-4 ring-1 ring-line">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-ink-2">你的反馈</h2>
        <div className="flex items-center gap-2">
          {feedback ? (
            <span className={`text-[12.5px] font-medium ${feedback.verdict === "up" ? "text-ok" : "text-hot"}`}>
              {feedback.verdict === "up" ? "👍 有用" : "👎 没用"}
            </span>
          ) : (
            <span className="text-[12px] text-ink-4">还没有反馈</span>
          )}
          <BookmarkButton itemId={item.id} bookmarked={item.bookmarked} />
        </div>
      </div>
      <p className="mt-1 text-[12.5px] leading-relaxed text-ink-4">
        {feedback
          ? feedback.reason
            ? `原因：${feedback.reason}`
            : "没有写原因。"
          : "点 👍 进入「精选」，点 👎 归入落选列表；原因可以不填。"}
      </p>
      {/* preventScrollReset：提交后重定向回本页，但页面要停在原位置，不要被 ScrollRestoration 拉回顶部。 */}
      <Form method="post" preventScrollReset className="mt-3 flex flex-wrap items-center gap-2">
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
      <PhoneBar back={{ to: "/", label: "情报" }} title={item.title} />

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
          返回情报
        </Link>

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px] text-ink-4 lg:mt-4">
          <span className="chip">{sourceLabel(item.source)}</span>
          {item.rejectionReason ? (
            <span className="chip text-hot">{rejectionReasonLabel(item.rejectionReason)}</span>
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

        {/* 不会生成推荐理由的条目不能写「正在生成」，否则永远转圈。 */}
        <TextSection
          title="推荐理由"
          text={item.recommendation}
          missing={item.recommendable ? "正在生成推荐理由…" : "暂无推荐理由"}
        />
        <TextSection title="原文简介" text={item.summary} missing="暂无简介" />

        <FeedbackPanel item={item} />

        <ModelSection item={item} />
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
          {notFound ? "它可能已被删除，或者链接里的编号不对。" : "稍后再试，或者回到首页看看情报。"}
        </p>
        <Link to="/" className={`${buttonClass("primary")} mt-6`}>
          返回情报
        </Link>
      </div>
    </div>
  );
}
