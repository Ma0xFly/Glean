import { Form, data, redirect, useActionData, useLoaderData } from "react-router";
import type { ActionFunctionArgs } from "react-router";
import type { DatabaseSync } from "node:sqlite";
import { getDatabase } from "../../../src/server/database.ts";
import {
  AdminPage,
  Button,
  Card,
  Empty,
  Field,
  Input,
  Select,
  Textarea,
} from "../../components/admin/ui";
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

const BILIBILI_ORDER_OPTIONS = [
  ["favorite", "收藏"],
  ["comment", "评论"],
  ["like", "点赞"],
  ["latest", "最新"],
] as const;

function KeywordRow({ keyword }: { keyword: KeywordConfig }) {
  return (
    <li className="rounded-tile bg-surface-2 p-3 ring-1 ring-line-soft">
      <Form
        method="post"
        className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_110px_110px_120px_auto]"
      >
        <input type="hidden" name="intent" value="keyword.update" />
        <input type="hidden" name="id" value={keyword.id} />
        <input type="hidden" name="source" value={keyword.source} />
        <Field label="搜索词">
          <Input name="searchTerm" defaultValue={keyword.searchTerm} required />
        </Field>
        {keyword.source === "bilibili" ? (
          <>
            <Field label="排序">
              <Select name="bilibiliOrder" defaultValue={keyword.bilibiliOrder ?? "favorite"}>
                {BILIBILI_ORDER_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="时间范围（天）">
              <Input type="number" min={1} max={3650} name="windowDays" defaultValue={keyword.windowDays ?? 30} />
            </Field>
            <Field label="取数条数">
              <Input type="number" min={1} max={500} name="fetchLimit" defaultValue={keyword.fetchLimit ?? 20} />
            </Field>
          </>
        ) : (
          <>
            <Field label="点赞下限（可空）">
              <Input type="number" min={0} name="xMinLikes" defaultValue={keyword.xMinLikes ?? ""} />
            </Field>
            <Field label="起始日期（可空）">
              <Input type="date" name="xSinceDate" defaultValue={keyword.xSinceDate ?? ""} />
            </Field>
          </>
        )}
        <div className="flex items-end">
          <Button type="submit">保存</Button>
        </div>
      </Form>
      <div className="mt-2 flex items-center justify-end border-t border-line-soft pt-2">
        <Form method="post">
          <input type="hidden" name="intent" value="keyword.delete" />
          <input type="hidden" name="id" value={keyword.id} />
          <Button type="submit" size="sm" tone="danger">
            删除关键词
          </Button>
        </Form>
      </div>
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
    <li className="space-y-4 rounded-tile bg-bg-sunk/40 p-3 ring-1 ring-line-soft">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <Form method="post" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="intent" value="tag.update" />
          <input type="hidden" name="id" value={tag.id} />
          <div className="w-56">
            <Field label="标签名称">
              <Input name="name" defaultValue={tag.name} required />
            </Field>
          </div>
          <Button type="submit">重命名</Button>
        </Form>
        <Form method="post">
          <input type="hidden" name="intent" value="tag.delete" />
          <input type="hidden" name="id" value={tag.id} />
          <Button type="submit" size="sm" tone="danger">
            删除标签
          </Button>
        </Form>
      </div>

      <div className="space-y-2">
        <h4 className="text-[13px] font-semibold text-ink-2">关键词</h4>
        {keywords.length === 0 ? (
          <p className="text-[12.5px] text-ink-4">还没有关键词。</p>
        ) : (
          <ul className="space-y-2">
            {keywords.map((keyword) => (
              <KeywordRow key={keyword.id} keyword={keyword} />
            ))}
          </ul>
        )}
      </div>

      <Form
        method="post"
        className="grid items-end gap-3 rounded-tile bg-surface/60 p-3 ring-1 ring-line-soft sm:grid-cols-[110px_minmax(0,1fr)_110px_120px_120px_auto]"
      >
        <input type="hidden" name="intent" value="keyword.create" />
        <input type="hidden" name="tagId" value={tag.id} />
        <Field label="信源">
          <Select name="source">
            <option value="bilibili">B站</option>
            <option value="x">X</option>
          </Select>
        </Field>
        <Field label="搜索词">
          <Input name="searchTerm" required />
        </Field>
        <Field label="B站排序">
          <Select name="bilibiliOrder">
            {BILIBILI_ORDER_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="B站时间范围（天）">
          <Input type="number" min={1} max={3650} name="windowDays" defaultValue={30} />
        </Field>
        <Field label="B站取数条数">
          <Input type="number" min={1} max={500} name="fetchLimit" defaultValue={20} />
        </Field>
        <div className="flex items-end">
          <Button type="submit" tone="primary">
            添加关键词
          </Button>
        </div>
        <Field label="X 点赞下限（可空）">
          <Input type="number" min={0} name="xMinLikes" />
        </Field>
        <Field label="X 起始日期（可空）">
          <Input type="date" name="xSinceDate" />
        </Field>
      </Form>

      <div className="space-y-2">
        <h4 className="text-[13px] font-semibold text-ink-2">互动量上下限</h4>
        <p className="text-[12px] leading-relaxed text-ink-4">
          下限留空 = 这个标签不做数字筛选，上限也不会生效。B站按收藏数、X 按点赞数筛选；填了下限后，上限留空表示不设上限。
        </p>
        {(["bilibili", "x"] as const).map((source) => {
          const limit = limits.find((entry) => entry.source === source);
          return (
            <div
              key={source}
              className="flex flex-wrap items-end gap-2 rounded-tile bg-surface/60 p-3 ring-1 ring-line-soft"
            >
              <span className="w-10 pb-2 text-[13px] text-ink-2">{source === "bilibili" ? "B站" : "X"}</span>
              <Form method="post" className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="intent" value="limit.save" />
                <input type="hidden" name="tagId" value={tag.id} />
                <input type="hidden" name="source" value={source} />
                <div className="w-28">
                  <Field label="下限">
                    <Input type="number" min={0} name="minValue" defaultValue={limit?.minValue ?? ""} />
                  </Field>
                </div>
                <div className="w-28">
                  <Field label="上限">
                    <Input type="number" min={0} name="maxValue" defaultValue={limit?.maxValue ?? ""} />
                  </Field>
                </div>
                <Button type="submit">保存上下限</Button>
              </Form>
              {limit ? (
                <Form method="post">
                  <input type="hidden" name="intent" value="limit.delete" />
                  <input type="hidden" name="id" value={limit.id} />
                  <Button type="submit" size="sm" tone="danger">
                    清除
                  </Button>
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
    <AdminPage
      title="主题、标签与关键词"
      subtitle="改完立即生效：采集脚本每轮开始时通过接口读取最新配置，不需要重启服务。"
    >
      {actionData?.error ? (
        <p role="alert" className="mb-4 rounded-control bg-hot-soft px-3 py-2 text-[13px] text-hot">
          {actionData.error}
        </p>
      ) : null}

      <div className="space-y-6">
        {snapshot.topics.length === 0 ? (
          <Card title="主题">
            <Empty>还没有主题，先添加一个。</Empty>
          </Card>
        ) : null}

        {snapshot.topics.map((topic) => {
          const subscriptions = subscriptionsByTopic.get(topic.id) ?? [];
          return (
            <Card
              key={topic.id}
              title={topic.name}
              right={
                <Form method="post">
                  <input type="hidden" name="intent" value="topic.delete" />
                  <input type="hidden" name="id" value={topic.id} />
                  <Button type="submit" size="sm" tone="danger">
                    删除主题
                  </Button>
                </Form>
              }
            >
              <div className="space-y-5">
                <Form
                  method="post"
                  className="grid items-start gap-3 sm:grid-cols-[220px_minmax(0,1fr)_auto]"
                >
                  <input type="hidden" name="intent" value="topic.update" />
                  <input type="hidden" name="id" value={topic.id} />
                  <Field label="主题名称">
                    <Input name="name" defaultValue={topic.name} required />
                  </Field>
                  <Field label="兴趣画像">
                    <Textarea
                      name="interestProfile"
                      rows={3}
                      defaultValue={topic.interestProfile}
                      placeholder="描述你在这个主题里关心什么"
                    />
                  </Field>
                  <div className="flex items-start pt-[22px]">
                    <Button type="submit" tone="primary">
                      保存主题
                    </Button>
                  </div>
                </Form>

                <section className="space-y-2">
                  <h3 className="text-[13px] font-semibold text-ink-2">标签</h3>
                  {topic.tags.length === 0 ? (
                    <p className="text-[12.5px] text-ink-4">这个主题还没有标签。</p>
                  ) : (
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
                  )}
                  <Form method="post" className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="intent" value="tag.create" />
                    <input type="hidden" name="topicId" value={topic.id} />
                    <div className="w-56">
                      <Field label="新标签名称">
                        <Input name="name" required />
                      </Field>
                    </div>
                    <Button type="submit">添加标签</Button>
                  </Form>
                </section>

                <section className="space-y-2">
                  <h3 className="text-[13px] font-semibold text-ink-2">监控的公众号</h3>
                  {subscriptions.length === 0 ? (
                    <p className="text-[12.5px] text-ink-4">这个主题还没有监控任何公众号。</p>
                  ) : (
                    <ul className="space-y-2">
                      {subscriptions.map((subscription) => (
                        <li key={subscription.id} className="flex flex-wrap items-end gap-2">
                          <Form method="post" className="flex flex-wrap items-end gap-2">
                            <input type="hidden" name="intent" value="wechat.update" />
                            <input type="hidden" name="id" value={subscription.id} />
                            <div className="w-52">
                              <Field label="公众号名称">
                                <Input name="accountName" defaultValue={subscription.accountName} required />
                              </Field>
                            </div>
                            <div className="w-44">
                              <Field label="公众号 ID（可空）">
                                <Input name="accountId" defaultValue={subscription.accountId ?? ""} />
                              </Field>
                            </div>
                            <Button type="submit">保存</Button>
                          </Form>
                          <Form method="post">
                            <input type="hidden" name="intent" value="wechat.delete" />
                            <input type="hidden" name="id" value={subscription.id} />
                            <Button type="submit" size="sm" tone="danger">
                              删除
                            </Button>
                          </Form>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Form method="post" className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="intent" value="wechat.create" />
                    <input type="hidden" name="topicId" value={topic.id} />
                    <div className="w-52">
                      <Field label="公众号名称">
                        <Input name="accountName" required />
                      </Field>
                    </div>
                    <div className="w-44">
                      <Field label="公众号 ID（可空）">
                        <Input name="accountId" />
                      </Field>
                    </div>
                    <Button type="submit">添加公众号</Button>
                  </Form>
                </section>
              </div>
            </Card>
          );
        })}

        <Card title="添加主题">
          <Form method="post" className="grid items-start gap-3 sm:grid-cols-[220px_minmax(0,1fr)_auto]">
            <input type="hidden" name="intent" value="topic.create" />
            <Field label="主题名称">
              <Input name="name" required />
            </Field>
            <Field label="兴趣画像">
              <Textarea name="interestProfile" rows={2} placeholder="可以稍后再填" />
            </Field>
            <div className="flex items-start pt-[22px]">
              <Button type="submit" tone="primary">
                添加主题
              </Button>
            </div>
          </Form>
        </Card>

        <Card title="采集设置">
          <Form method="post" className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="intent" value="settings.update" />
            <div className="w-44">
              <Field label="X 两次搜索的间隔（秒）">
                <Input
                  type="number"
                  min={1}
                  max={86400}
                  name="xSearchIntervalSeconds"
                  defaultValue={snapshot.settings.xSearchIntervalSeconds}
                />
              </Field>
            </div>
            <div className="w-44">
              <Field label="X 关键词总数上限">
                <Input
                  type="number"
                  min={1}
                  max={500}
                  name="xKeywordLimit"
                  defaultValue={snapshot.settings.xKeywordLimit}
                />
              </Field>
            </div>
            <Button type="submit">保存设置</Button>
          </Form>
        </Card>
      </div>
    </AdminPage>
  );
}
