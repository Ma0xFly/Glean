import { Form, data, redirect, useActionData, useLoaderData } from "react-router";
import type { ActionFunctionArgs } from "react-router";
import type { DatabaseSync } from "node:sqlite";
import {
  ConfigError,
  createKeyword,
  createTag,
  createTopic,
  createWechatSubscription,
  deleteEngagementLimit,
  deleteKeyword,
  deleteTag,
  deleteTopic,
  deleteWechatSubscription,
  getDatabase,
  readConfigSnapshot,
  saveEngagementLimit,
  updateKeyword,
  updateSettings,
  updateTag,
  updateTopic,
  updateWechatSubscription,
} from "../../../src/server/config.server.ts";
import type { KeywordConfig, TagConfig } from "../../../src/server/config.server.ts";

export async function loader() {
  return readConfigSnapshot(getDatabase());
}

const text = (form: FormData, name: string): string | undefined => {
  const value = form.get(name);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
};
const requiredText = (form: FormData, name: string): string => text(form, name) ?? "";
const id = (form: FormData, name: string): number => Number(text(form, name));
const nullableNumber = (form: FormData, name: string): number | null => {
  const value = text(form, name);
  return value === undefined ? null : Number(value);
};
const optionalNumber = (form: FormData, name: string): number | undefined => {
  const value = text(form, name);
  return value === undefined ? undefined : Number(value);
};

/** 页面只做表单到服务函数的映射；校验和业务规则都在 src/server/config.server.ts 里一份。 */
function applyIntent(db: DatabaseSync, intent: string, form: FormData): void {
  switch (intent) {
    case "topic.create":
      createTopic(db, { name: requiredText(form, "name"), interestProfile: text(form, "interestProfile") ?? "" });
      return;
    case "topic.update":
      updateTopic(db, id(form, "id"), {
        name: requiredText(form, "name"),
        interestProfile: text(form, "interestProfile") ?? "",
      });
      return;
    case "topic.delete":
      deleteTopic(db, id(form, "id"));
      return;
    case "tag.create":
      createTag(db, { topicId: id(form, "topicId"), name: requiredText(form, "name") });
      return;
    case "tag.update":
      updateTag(db, id(form, "id"), { name: requiredText(form, "name") });
      return;
    case "tag.delete":
      deleteTag(db, id(form, "id"));
      return;
    case "keyword.create": {
      const source = requiredText(form, "source");
      createKeyword(db, {
        tagId: id(form, "tagId"),
        source,
        searchTerm: requiredText(form, "searchTerm"),
        ...keywordConditions(source, form),
      });
      return;
    }
    case "keyword.update": {
      const source = requiredText(form, "source");
      updateKeyword(db, id(form, "id"), {
        searchTerm: requiredText(form, "searchTerm"),
        ...keywordConditions(source, form),
      });
      return;
    }
    case "keyword.delete":
      deleteKeyword(db, id(form, "id"));
      return;
    case "limit.save":
      saveEngagementLimit(db, {
        tagId: id(form, "tagId"),
        source: requiredText(form, "source"),
        minValue: nullableNumber(form, "minValue"),
        maxValue: nullableNumber(form, "maxValue"),
      });
      return;
    case "limit.delete":
      deleteEngagementLimit(db, id(form, "id"));
      return;
    case "wechat.create":
      createWechatSubscription(db, {
        topicId: id(form, "topicId"),
        accountName: requiredText(form, "accountName"),
        accountId: text(form, "accountId") ?? null,
      });
      return;
    case "wechat.update":
      updateWechatSubscription(db, id(form, "id"), {
        accountName: requiredText(form, "accountName"),
        accountId: text(form, "accountId") ?? null,
      });
      return;
    case "wechat.delete":
      deleteWechatSubscription(db, id(form, "id"));
      return;
    case "settings.update":
      updateSettings(db, {
        xSearchIntervalSeconds: optionalNumber(form, "xSearchIntervalSeconds"),
        xKeywordLimit: optionalNumber(form, "xKeywordLimit"),
      });
      return;
    default:
      throw new ConfigError(400, "未知的操作");
  }
}

function keywordConditions(source: string, form: FormData) {
  if (source === "bilibili") {
    return {
      bilibiliOrder: requiredText(form, "bilibiliOrder"),
      windowDays: nullableNumber(form, "windowDays"),
      fetchLimit: nullableNumber(form, "fetchLimit"),
    };
  }
  return {
    xMinLikes: nullableNumber(form, "xMinLikes"),
    xSinceDate: text(form, "xSinceDate") ?? null,
  };
}

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  try {
    applyIntent(getDatabase(), String(form.get("intent") ?? ""), form);
    return redirect("/admin/config");
  } catch (error) {
    if (error instanceof ConfigError) return data({ error: error.message }, { status: error.status });
    throw error;
  }
}

const inputClass = "rounded border border-neutral-400 bg-transparent px-2 py-1 text-sm";
const buttonClass = "rounded border border-neutral-400 px-2 py-1 text-sm hover:bg-neutral-500/10";

function KeywordRow({ keyword }: { keyword: KeywordConfig }) {
  return (
    <li className="flex flex-wrap items-end gap-2 text-sm">
      <Form method="post" className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="intent" value="keyword.update" />
        <input type="hidden" name="id" value={keyword.id} />
        <input type="hidden" name="source" value={keyword.source} />
        <label className="flex flex-col gap-1">
          搜索词
          <input className={inputClass} name="searchTerm" defaultValue={keyword.searchTerm} required />
        </label>
        {keyword.source === "bilibili" ? (
          <>
            <label className="flex flex-col gap-1">
              排序
              <select className={inputClass} name="bilibiliOrder" defaultValue={keyword.bilibiliOrder ?? "favorite"}>
                <option value="favorite">收藏</option>
                <option value="comment">评论</option>
                <option value="like">点赞</option>
                <option value="latest">最新</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              时间范围（天）
              <input
                className={`${inputClass} w-24`}
                type="number"
                min={1}
                max={3650}
                name="windowDays"
                defaultValue={keyword.windowDays ?? 30}
              />
            </label>
            <label className="flex flex-col gap-1">
              取数条数
              <input
                className={`${inputClass} w-24`}
                type="number"
                min={1}
                max={500}
                name="fetchLimit"
                defaultValue={keyword.fetchLimit ?? 20}
              />
            </label>
          </>
        ) : (
          <>
            <label className="flex flex-col gap-1">
              点赞下限（可空）
              <input
                className={`${inputClass} w-28`}
                type="number"
                min={0}
                name="xMinLikes"
                defaultValue={keyword.xMinLikes ?? ""}
              />
            </label>
            <label className="flex flex-col gap-1">
              起始日期（可空）
              <input className={inputClass} type="date" name="xSinceDate" defaultValue={keyword.xSinceDate ?? ""} />
            </label>
          </>
        )}
        <button className={buttonClass} type="submit">
          保存
        </button>
      </Form>
      <Form method="post">
        <input type="hidden" name="intent" value="keyword.delete" />
        <input type="hidden" name="id" value={keyword.id} />
        <button className={buttonClass} type="submit">
          删除
        </button>
      </Form>
    </li>
  );
}

function TagBlock({
  tag,
  keywords,
  limits,
}: {
  tag: TagConfig;
  keywords: KeywordConfig[];
  limits: { id: number; source: string; minValue: number | null; maxValue: number | null }[];
}) {
  return (
    <li className="space-y-3 rounded border border-neutral-400/60 p-3">
      <div className="flex flex-wrap items-end gap-2">
        <Form method="post" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="intent" value="tag.update" />
          <input type="hidden" name="id" value={tag.id} />
          <label className="flex flex-col gap-1 text-sm">
            标签名称
            <input className={inputClass} name="name" defaultValue={tag.name} required />
          </label>
          <button className={buttonClass} type="submit">
            重命名
          </button>
        </Form>
        <Form method="post">
          <input type="hidden" name="intent" value="tag.delete" />
          <input type="hidden" name="id" value={tag.id} />
          <button className={buttonClass} type="submit">
            删除标签
          </button>
        </Form>
      </div>

      <h4 className="text-sm font-semibold">关键词</h4>
      {keywords.length === 0 ? (
        <p className="text-sm opacity-70">还没有关键词。</p>
      ) : (
        <ul className="space-y-2">
          {keywords.map((keyword) => (
            <KeywordRow key={keyword.id} keyword={keyword} />
          ))}
        </ul>
      )}
      <Form method="post" className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="intent" value="keyword.create" />
        <input type="hidden" name="tagId" value={tag.id} />
        <label className="flex flex-col gap-1 text-sm">
          信源
          <select className={inputClass} name="source">
            <option value="bilibili">B站</option>
            <option value="x">X</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          搜索词
          <input className={inputClass} name="searchTerm" required />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          B站排序
          <select className={inputClass} name="bilibiliOrder">
            <option value="favorite">收藏</option>
            <option value="comment">评论</option>
            <option value="like">点赞</option>
            <option value="latest">最新</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          B站时间范围（天）
          <input className={`${inputClass} w-24`} type="number" min={1} max={3650} name="windowDays" defaultValue={30} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          B站取数条数
          <input className={`${inputClass} w-24`} type="number" min={1} max={500} name="fetchLimit" defaultValue={20} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          X 点赞下限（可空）
          <input className={`${inputClass} w-28`} type="number" min={0} name="xMinLikes" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          X 起始日期（可空）
          <input className={inputClass} type="date" name="xSinceDate" />
        </label>
        <button className={buttonClass} type="submit">
          添加关键词
        </button>
      </Form>

      <h4 className="text-sm font-semibold">互动量上下限</h4>
      <p className="text-xs opacity-70">
        下限可空。B站按收藏数、X 按点赞数筛选；两边都留空表示不设上下限。
      </p>
      <div className="space-y-2">
        {(["bilibili", "x"] as const).map((source) => {
          const limit = limits.find((entry) => entry.source === source);
          return (
            <div key={source} className="flex flex-wrap items-end gap-2 text-sm">
              <span className="w-10">{source === "bilibili" ? "B站" : "X"}</span>
              <Form method="post" className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="intent" value="limit.save" />
                <input type="hidden" name="tagId" value={tag.id} />
                <input type="hidden" name="source" value={source} />
                <label className="flex flex-col gap-1">
                  下限
                  <input
                    className={`${inputClass} w-28`}
                    type="number"
                    min={0}
                    name="minValue"
                    defaultValue={limit?.minValue ?? ""}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  上限
                  <input
                    className={`${inputClass} w-28`}
                    type="number"
                    min={0}
                    name="maxValue"
                    defaultValue={limit?.maxValue ?? ""}
                  />
                </label>
                <button className={buttonClass} type="submit">
                  保存上下限
                </button>
              </Form>
              {limit ? (
                <Form method="post">
                  <input type="hidden" name="intent" value="limit.delete" />
                  <input type="hidden" name="id" value={limit.id} />
                  <button className={buttonClass} type="submit">
                    清除
                  </button>
                </Form>
              ) : null}
            </div>
          );
        })}
      </div>
    </li>
  );
}

export default function AdminConfig() {
  const snapshot = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const keywordsByTag = new Map<number, KeywordConfig[]>();
  for (const keyword of snapshot.keywords) {
    const list = keywordsByTag.get(keyword.tagId) ?? [];
    list.push(keyword);
    keywordsByTag.set(keyword.tagId, list);
  }
  const limitsByTag = new Map<number, typeof snapshot.engagementLimits>();
  for (const limit of snapshot.engagementLimits) {
    const list = limitsByTag.get(limit.tagId) ?? [];
    list.push(limit);
    limitsByTag.set(limit.tagId, list);
  }
  const subscriptionsByTopic = new Map<number, typeof snapshot.wechatSubscriptions>();
  for (const subscription of snapshot.wechatSubscriptions) {
    const list = subscriptionsByTopic.get(subscription.topicId) ?? [];
    list.push(subscription);
    subscriptionsByTopic.set(subscription.topicId, list);
  }

  return (
    <section className="space-y-6">
      <h1 className="text-2xl font-semibold">主题、标签与关键词</h1>
      <p className="text-sm opacity-70">
        配置改完立即生效：采集脚本每轮开始时通过接口读取最新配置，不需要重启服务。
      </p>

      {actionData?.error ? (
        <p role="alert" className="rounded border border-red-500 bg-red-500/10 px-3 py-2 text-sm">
          {actionData.error}
        </p>
      ) : null}

      {snapshot.topics.length === 0 ? <p className="text-sm opacity-70">还没有主题，先添加一个。</p> : null}

      <div className="space-y-4">
        {snapshot.topics.map((topic) => {
          const subscriptions = subscriptionsByTopic.get(topic.id) ?? [];
          return (
            <article key={topic.id} className="space-y-4 rounded border border-neutral-400 p-4">
              <h2 className="text-xl font-semibold">{topic.name}</h2>
              <div className="flex flex-wrap items-start gap-3">
                <Form method="post" className="flex flex-1 flex-wrap items-end gap-2">
                  <input type="hidden" name="intent" value="topic.update" />
                  <input type="hidden" name="id" value={topic.id} />
                  <label className="flex flex-col gap-1 text-sm">
                    主题名称
                    <input className={inputClass} name="name" defaultValue={topic.name} required />
                  </label>
                  <label className="flex min-w-72 flex-1 flex-col gap-1 text-sm">
                    兴趣画像
                    <textarea
                      className={inputClass}
                      name="interestProfile"
                      rows={3}
                      defaultValue={topic.interestProfile}
                      placeholder="描述你在这个主题里关心什么"
                    />
                  </label>
                  <button className={buttonClass} type="submit">
                    保存主题
                  </button>
                </Form>
                <Form method="post">
                  <input type="hidden" name="intent" value="topic.delete" />
                  <input type="hidden" name="id" value={topic.id} />
                  <button className={buttonClass} type="submit">
                    删除主题
                  </button>
                </Form>
              </div>

              <h3 className="text-lg font-semibold">标签</h3>
              {topic.tags.length === 0 ? <p className="text-sm opacity-70">这个主题还没有标签。</p> : null}
              <ul className="space-y-3">
                {topic.tags.map((tag) => (
                  <TagBlock
                    key={tag.id}
                    tag={tag}
                    keywords={keywordsByTag.get(tag.id) ?? []}
                    limits={limitsByTag.get(tag.id) ?? []}
                  />
                ))}
              </ul>
              <Form method="post" className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="intent" value="tag.create" />
                <input type="hidden" name="topicId" value={topic.id} />
                <label className="flex flex-col gap-1 text-sm">
                  新标签名称
                  <input className={inputClass} name="name" required />
                </label>
                <button className={buttonClass} type="submit">
                  添加标签
                </button>
              </Form>

              <h3 className="text-lg font-semibold">监控的公众号</h3>
              {subscriptions.length === 0 ? (
                <p className="text-sm opacity-70">这个主题还没有监控任何公众号。</p>
              ) : (
                <ul className="space-y-2">
                  {subscriptions.map((subscription) => (
                    <li key={subscription.id} className="flex flex-wrap items-end gap-2">
                      <Form method="post" className="flex flex-wrap items-end gap-2">
                        <input type="hidden" name="intent" value="wechat.update" />
                        <input type="hidden" name="id" value={subscription.id} />
                        <label className="flex flex-col gap-1 text-sm">
                          公众号名称
                          <input className={inputClass} name="accountName" defaultValue={subscription.accountName} required />
                        </label>
                        <label className="flex flex-col gap-1 text-sm">
                          公众号 ID（可空）
                          <input className={inputClass} name="accountId" defaultValue={subscription.accountId ?? ""} />
                        </label>
                        <button className={buttonClass} type="submit">
                          保存
                        </button>
                      </Form>
                      <Form method="post">
                        <input type="hidden" name="intent" value="wechat.delete" />
                        <input type="hidden" name="id" value={subscription.id} />
                        <button className={buttonClass} type="submit">
                          删除
                        </button>
                      </Form>
                    </li>
                  ))}
                </ul>
              )}
              <Form method="post" className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="intent" value="wechat.create" />
                <input type="hidden" name="topicId" value={topic.id} />
                <label className="flex flex-col gap-1 text-sm">
                  公众号名称
                  <input className={inputClass} name="accountName" required />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  公众号 ID（可空）
                  <input className={inputClass} name="accountId" />
                </label>
                <button className={buttonClass} type="submit">
                  添加公众号
                </button>
              </Form>
            </article>
          );
        })}
      </div>

      <article className="space-y-3 rounded border border-neutral-400 p-4">
        <h2 className="text-xl font-semibold">添加主题</h2>
        <Form method="post" className="flex flex-wrap items-start gap-2">
          <input type="hidden" name="intent" value="topic.create" />
          <label className="flex flex-col gap-1 text-sm">
            主题名称
            <input className={inputClass} name="name" required />
          </label>
          <label className="flex min-w-72 flex-1 flex-col gap-1 text-sm">
            兴趣画像
            <textarea className={inputClass} name="interestProfile" rows={2} placeholder="可以稍后再填" />
          </label>
          <button className={buttonClass} type="submit">
            添加主题
          </button>
        </Form>
      </article>

      <article className="space-y-3 rounded border border-neutral-400 p-4">
        <h2 className="text-xl font-semibold">采集设置</h2>
        <Form method="post" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="intent" value="settings.update" />
          <label className="flex flex-col gap-1 text-sm">
            X 两次搜索的间隔（秒）
            <input
              className={`${inputClass} w-32`}
              type="number"
              min={1}
              max={86400}
              name="xSearchIntervalSeconds"
              defaultValue={snapshot.settings.xSearchIntervalSeconds}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            X 关键词总数上限
            <input
              className={`${inputClass} w-32`}
              type="number"
              min={1}
              max={500}
              name="xKeywordLimit"
              defaultValue={snapshot.settings.xKeywordLimit}
            />
          </label>
          <button className={buttonClass} type="submit">
            保存设置
          </button>
        </Form>
      </article>
    </section>
  );
}
