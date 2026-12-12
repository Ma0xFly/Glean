import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { Link, useLoaderData } from "react-router";
import { getDatabase } from "../../src/server/database.ts";
import { readFeed, readFeedTopics } from "../../src/server/feed.ts";
import { ThemeSwitch } from "../components/shell/ThemeSwitch";
import { buttonClass } from "../components/ui/Controls";
import { Kicker } from "../components/ui/Kicker";
import { Wordmark } from "../components/Wordmark";
import { Engagement, ItemTags, formatBeijingTime, sourceLabel } from "./feed-view";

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
    topics: readFeedTopics(db),
  };
}

function feedHref(topicId: number | null, tagId: number | null): string {
  const params = new URLSearchParams();
  if (topicId !== null) params.set("topicId", String(topicId));
  if (tagId !== null) params.set("tagId", String(tagId));
  const query = params.toString();
  return query ? `/?${query}` : "/";
}

const ACTIVE_CHIP = "border-accent bg-accent text-accent-contrast hover:text-accent-contrast";

export default function Home() {
  const { items, topics, topicId, tagId } = useLoaderData<typeof loader>();
  // 选中主题时标签行只列该主题；未选主题时列出全部标签并带主题名前缀。
  const tagGroups = topicId === null ? topics : topics.filter((topic) => topic.id === topicId);
  const filtered = topicId !== null || tagId !== null;

  return (
    <div className="min-h-dvh bg-bg">
      <header className="mx-auto flex w-full max-w-[1080px] items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <Link to="/" aria-label="Glean 首页">
          <Wordmark />
        </Link>
        <div className="flex items-center gap-2">
          <ThemeSwitch />
          <Link to="/admin/config" className={buttonClass("primary")}>
            进入后台
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1080px] px-4 pb-20 sm:px-6">
        <section className="border-b border-line pb-8 pt-10 sm:pt-14">
          <Kicker>个人情报站</Kicker>
          <h1 className="mt-4 max-w-[620px] text-[30px] font-semibold leading-tight tracking-tight text-ink sm:text-[38px]">
            从信源里捞出你还没刷到的好东西。
          </h1>
          <p className="mt-3 max-w-[560px] text-[14px] leading-relaxed text-ink-3">
            Glean 从 B站、X 和公众号里取回条目，按你关心的话题筛选、评分，把值得看的放在这里。
          </p>
        </section>

        <section className="pt-8" aria-labelledby="fresh-title">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="fresh-title" className="text-[19px] font-semibold tracking-tight text-ink">
                新料
              </h2>
              <p className="mt-1 text-[13px] text-ink-3">
                按发布时间从新到旧，未知时间排在最后；时间为北京时间。
              </p>
            </div>
            <span className="chip">{items.length} 条</span>
          </div>

          <div className="card mt-4 px-4 py-3">
            <div className="flex items-start gap-3">
              <span className="w-10 shrink-0 pt-1 text-[12px] text-ink-4">主题</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Link to={feedHref(null, null)} className={`chip ${!filtered ? ACTIVE_CHIP : ""}`}>
                  全部
                </Link>
                {topics.map((topic) => (
                  <Link
                    key={topic.id}
                    to={feedHref(topic.id, null)}
                    className={`chip ${topicId === topic.id ? ACTIVE_CHIP : ""}`}
                  >
                    {topic.name}
                  </Link>
                ))}
                {topics.length === 0 ? (
                  <Link to="/admin/config" className="chip">
                    去后台添加主题和标签
                  </Link>
                ) : null}
              </div>
            </div>
            <div className="mt-2 flex items-start gap-3">
              <span className="w-10 shrink-0 pt-1 text-[12px] text-ink-4">标签</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Link
                  to={feedHref(topicId, null)}
                  className={`chip ${tagId === null ? ACTIVE_CHIP : ""}`}
                >
                  全部标签
                </Link>
                {tagGroups.flatMap((topic) =>
                  topic.tags.map((tag) => (
                    <Link
                      key={tag.id}
                      to={feedHref(topic.id, tag.id)}
                      title={`主题：${topic.name}`}
                      className={`chip ${tagId === tag.id ? ACTIVE_CHIP : ""}`}
                    >
                      {topicId === null ? `${topic.name} · ${tag.name}` : tag.name}
                    </Link>
                  )),
                )}
              </div>
            </div>
          </div>

          {items.length === 0 ? (
            <div className="card mt-4 flex flex-col items-center px-6 py-16 text-center">
              <p className="text-[15px] font-semibold text-ink-2">{filtered ? "当前筛选下还没有新料" : "还没有新料"}</p>
              <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-ink-4">
                {filtered ? "换一个主题或标签试试。" : "采集脚本推送后，条目会按发布时间出现在这里。"}
              </p>
              {filtered ? (
                <Link to="/" className={`${buttonClass("secondary")} mt-5`}>
                  清除筛选
                </Link>
              ) : null}
            </div>
          ) : (
            <ul className="mt-4 flex flex-col gap-3">
              {items.map((item) => (
                <li key={item.id}>
                  <Link to={`/items/${item.id}`} className="card card-hover block px-4 py-4 sm:px-5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12px] text-ink-4">
                      <span className="chip">{sourceLabel(item.source)}</span>
                      <span>{item.author ?? "作者未知"}</span>
                      <span className="num">
                        {formatBeijingTime(item.publishedAt) ?? "时间未知"}
                      </span>
                    </div>
                    <h3 className="mt-2.5 text-[16px] font-semibold leading-snug tracking-tight text-ink">
                      {item.title}
                    </h3>
                    {item.summary ? (
                      <p className="mt-1.5 line-clamp-3 text-[13.5px] leading-relaxed text-ink-3">{item.summary}</p>
                    ) : null}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <ItemTags tags={item.tags} />
                      <Engagement data={item.engagement} />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
