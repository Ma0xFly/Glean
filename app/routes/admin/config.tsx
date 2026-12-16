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
import { Badge } from "../../components/ui/Badge";
import { IconChevronRight, IconPlus } from "../../components/icons";
import {
  ModelSettingsError,
  readModelSettings,
  updateModelSettings,
} from "../../../src/server/model-settings.ts";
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
import type { EngagementLimitConfig, KeywordConfig, TagConfig } from "../../../src/server/config.server.ts";

export async function loader() {
  const db = getDatabase();
  return { ...readConfigSnapshot(db), pickMinScore: readModelSettings(db).pickMinScore };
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
    case "tag.toggle":
      // 只切 enabled，不改名字；关键词自己的开关保持原样，重新启用标签时能恢复。
      updateTag(db, id(form, "id"), { enabled: form.get("enabled") === "1" });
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
    case "keyword.toggle":
      updateKeyword(db, id(form, "id"), { enabled: form.get("enabled") === "1" });
      return;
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
        maxAgeDays: optionalNumber(form, "maxAgeDays"),
      });
      return;
    case "model.pickMinScore": {
      const raw = text(form, "pickMinScore");
      if (raw === undefined) throw new ModelSettingsError("精选门槛不能为空");
      updateModelSettings(db, { pickMinScore: Number(raw) });
      return;
    }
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
    if (error instanceof ConfigError || error instanceof ModelSettingsError) {
      return data({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}

const BILIBILI_ORDER_OPTIONS = [
  ["favorite", "收藏"],
  ["comment", "评论"],
  ["like", "点赞"],
  ["latest", "最新"],
] as const;

const SOURCE_LABELS = { bilibili: "B站", x: "X" } as const;
const LIMIT_SOURCES = ["bilibili", "x"] as const;

// 折叠箭头只在所属 details 打开时旋转；用 CSS 选择器而不是 Tailwind 的 group，
// 否则嵌套的 details 会让内层箭头跟着外层一起转（见 app.css 的 details-chevron）。
const CHEVRON = "details-chevron ml-auto shrink-0 text-ink-4";

/** 一行概要：B站 显示排序/时间/条数，X 显示点赞下限和起始日期，空条件显示「不限条件」。 */
function keywordConditionSummary(keyword: KeywordConfig): string {
  if (keyword.source === "bilibili") {
    const order = keyword.bilibiliOrder ?? "favorite";
    const orderLabel = BILIBILI_ORDER_OPTIONS.find(([value]) => value === order)?.[1] ?? "收藏";
    return `${orderLabel} · ${keyword.windowDays ?? 30} 天 · ${keyword.fetchLimit ?? 20} 条`;
  }
  const parts: string[] = [];
  if (keyword.xMinLikes != null) parts.push(`赞≥${keyword.xMinLikes}`);
  if (keyword.xSinceDate) parts.push(`${keyword.xSinceDate} 起`);
  return parts.length ? parts.join(" · ") : "不限条件";
}

function StatusBadge({ enabled }: { enabled: boolean }) {
  return (
    <Badge tone={enabled ? "ok" : "neutral"} dot>
      {enabled ? "启用" : "停用"}
    </Badge>
  );
}

function KeywordRow({ keyword }: { keyword: KeywordConfig }) {
  return (
    <li className={`rounded-tile ring-1 ring-line-soft ${keyword.enabled ? "bg-surface-2" : "bg-bg-sunk/50"}`}>
      <div className="flex items-start gap-2 p-2">
        <details className="min-w-0 flex-1">
          <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 rounded-control px-1.5 py-1.5 hover:bg-bg-sunk/50 [&::-webkit-details-marker]:hidden">
            <Badge tone={keyword.source === "bilibili" ? "accent" : "neutral"}>{SOURCE_LABELS[keyword.source]}</Badge>
            <span className={`min-w-0 break-all text-[13px] font-medium ${keyword.enabled ? "text-ink-2" : "text-ink-4"}`}>
              {keyword.searchTerm}
            </span>
            <span className="text-[12px] text-ink-4">{keywordConditionSummary(keyword)}</span>
            <IconChevronRight size={16} className={CHEVRON} />
          </summary>

          <div className="mt-1 space-y-3 border-t border-line-soft px-1.5 pt-3">
            <Form
              method="post"
              className={`grid items-end gap-2 ${
                keyword.source === "bilibili"
                  ? "sm:grid-cols-[minmax(0,1fr)_100px_110px_100px_auto]"
                  : "sm:grid-cols-[minmax(0,1fr)_120px_150px_auto]"
              }`}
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

            <details className="rounded-control border border-line-soft bg-bg-sunk/40">
              <summary
                aria-label={`高级：${keyword.searchTerm} 的删除操作`}
                className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-[12px] font-medium text-ink-3 [&::-webkit-details-marker]:hidden"
              >
                高级
                <IconChevronRight size={14} className={CHEVRON} />
              </summary>
              <div className="space-y-2 border-t border-line-soft px-2.5 py-2.5">
                <p className="text-[12px] leading-relaxed text-ink-4">
                  删除关键词不会删条目；历史条目仍保留这个标签，只是不再记录是哪个关键词找到的。
                </p>
                <Form method="post">
                  <input type="hidden" name="intent" value="keyword.delete" />
                  <input type="hidden" name="id" value={keyword.id} />
                  <Button type="submit" size="sm" tone="danger">
                    删除关键词
                  </Button>
                </Form>
              </div>
            </details>
          </div>
        </details>

        <Form method="post" className="shrink-0 pt-1">
          <input type="hidden" name="intent" value="keyword.toggle" />
          <input type="hidden" name="id" value={keyword.id} />
          <input type="hidden" name="enabled" value={keyword.enabled ? "0" : "1"} />
          <Button
            type="submit"
            size="sm"
            title={`${keyword.enabled ? "停用" : "启用"}关键词 ${keyword.searchTerm}`}
          >
            {keyword.enabled ? "停用" : "启用"}
          </Button>
        </Form>
      </div>
    </li>
  );
}

function AddKeywordForms({ tagId }: { tagId: number }) {
  return (
    <details className="rounded-tile border border-line-soft bg-surface/60">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[12.5px] font-medium text-ink-3 [&::-webkit-details-marker]:hidden">
        <IconPlus size={14} />
        添加关键词
        <IconChevronRight size={14} className={CHEVRON} />
      </summary>
      <div className="space-y-3 border-t border-line-soft p-3">
        <Form
          method="post"
          className="grid items-end gap-3 rounded-tile bg-bg-sunk/40 p-3 ring-1 ring-line-soft sm:grid-cols-[minmax(0,1fr)_100px_110px_100px_auto]"
        >
          <input type="hidden" name="intent" value="keyword.create" />
          <input type="hidden" name="tagId" value={tagId} />
          <input type="hidden" name="source" value="bilibili" />
          <Field label="搜索词">
            <Input name="searchTerm" required placeholder="例如：FDE 实践" />
          </Field>
          <Field label="排序">
            <Select name="bilibiliOrder" defaultValue="favorite">
              {BILIBILI_ORDER_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="时间范围（天）">
            <Input type="number" min={1} max={3650} name="windowDays" defaultValue={30} />
          </Field>
          <Field label="取数条数">
            <Input type="number" min={1} max={500} name="fetchLimit" defaultValue={20} />
          </Field>
          <div className="flex items-end">
            <Button type="submit" tone="primary">
              添加 B站 关键词
            </Button>
          </div>
        </Form>

        <Form
          method="post"
          className="grid items-end gap-3 rounded-tile bg-bg-sunk/40 p-3 ring-1 ring-line-soft sm:grid-cols-[minmax(0,1fr)_120px_150px_auto]"
        >
          <input type="hidden" name="intent" value="keyword.create" />
          <input type="hidden" name="tagId" value={tagId} />
          <input type="hidden" name="source" value="x" />
          <Field label="搜索词">
            <Input name="searchTerm" required placeholder="例如：omarchy plugin" />
          </Field>
          <Field label="点赞下限（可空）">
            <Input type="number" min={0} name="xMinLikes" />
          </Field>
          <Field label="起始日期（可空）">
            <Input type="date" name="xSinceDate" />
          </Field>
          <div className="flex items-end">
            <Button type="submit" tone="primary">
              添加 X 关键词
            </Button>
          </div>
        </Form>
      </div>
    </details>
  );
}

function TagBlock({
  tag,
  keywords,
  limits,
}: {
  tag: TagConfig;
  keywords: KeywordConfig[];
  limits: EngagementLimitConfig[];
}) {
  const limitBySource = new Map(limits.map((limit) => [limit.source, limit]));
  return (
    <li className={`rounded-tile ring-1 ring-line-soft ${tag.enabled ? "bg-bg-sunk/40" : "bg-bg-sunk/70"}`}>
      <details>
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
          <span className={`min-w-0 break-words text-[13.5px] font-medium ${tag.enabled ? "text-ink" : "text-ink-3"}`}>
            {tag.name}
          </span>
          <StatusBadge enabled={tag.enabled} />
          <span className="text-[12px] text-ink-4">关键词 {keywords.length} 个</span>
          <IconChevronRight size={16} className={CHEVRON} />
        </summary>

        <div className="space-y-4 border-t border-line-soft px-3 py-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <Form method="post" className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="intent" value="tag.update" />
              <input type="hidden" name="id" value={tag.id} />
              <div className="w-full sm:w-56">
                <Field label="标签名称">
                  <Input name="name" defaultValue={tag.name} required />
                </Field>
              </div>
              <Button type="submit">重命名</Button>
            </Form>
            <Form method="post">
              <input type="hidden" name="intent" value="tag.toggle" />
              <input type="hidden" name="id" value={tag.id} />
              <input type="hidden" name="enabled" value={tag.enabled ? "0" : "1"} />
              <Button type="submit" size="sm" title={`${tag.enabled ? "停用" : "启用"}标签 ${tag.name}`}>
                {tag.enabled ? "停用" : "启用"}
              </Button>
            </Form>
          </div>

          <section className="space-y-2">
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
            <AddKeywordForms tagId={tag.id} />
          </section>

          <section className="space-y-2">
            <h4 className="text-[13px] font-semibold text-ink-2">互动量上下限</h4>
            <p className="text-[12px] leading-relaxed text-ink-4">
              下限留空 = 这个标签不做数字筛选，上限也不会生效。B站按收藏数、X 按点赞数筛选；填了下限后，上限留空表示不设上限。
            </p>
            {LIMIT_SOURCES.map((source) => {
              const limit = limitBySource.get(source);
              return (
                <div
                  key={source}
                  className="flex flex-wrap items-end gap-2 rounded-tile bg-surface/60 p-3 ring-1 ring-line-soft"
                >
                  <span className="w-10 pb-2 text-[13px] text-ink-2">{SOURCE_LABELS[source]}</span>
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
                </div>
              );
            })}
          </section>

          <details className="rounded-control border border-line-soft bg-bg-sunk/50">
            <summary
              aria-label={`高级：${tag.name} 的清理与删除`}
              className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-[12px] font-medium text-ink-3 [&::-webkit-details-marker]:hidden"
            >
              高级
              <IconChevronRight size={14} className={CHEVRON} />
            </summary>
            <div className="space-y-3 border-t border-line-soft px-2.5 py-2.5">
              {LIMIT_SOURCES.map((source) => {
                const limit = limitBySource.get(source);
                if (!limit) return null;
                return (
                  <Form
                    key={source}
                    method="post"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface/60 px-2.5 py-2 ring-1 ring-line-soft"
                  >
                    <span className="text-[12px] text-ink-3">清除 {SOURCE_LABELS[source]} 的互动量上下限</span>
                    <input type="hidden" name="intent" value="limit.delete" />
                    <input type="hidden" name="id" value={limit.id} />
                    <Button type="submit" size="sm" tone="danger">
                      清除
                    </Button>
                  </Form>
                );
              })}

              <div className="space-y-2 rounded-control border border-hot/25 bg-hot-soft/40 p-2.5">
                <p className="text-[12.5px] leading-relaxed text-ink-3">
                  删除标签「{tag.name}」会删除该标签的 {keywords.length} 个关键词，历史条目上的这个标签也会被移除。
                </p>
                <Form method="post">
                  <input type="hidden" name="intent" value="tag.delete" />
                  <input type="hidden" name="id" value={tag.id} />
                  <Button type="submit" size="sm" tone="danger">
                    删除标签
                  </Button>
                </Form>
              </div>
            </div>
          </details>
        </div>
      </details>
    </li>
  );
}

function TopicCard({
  topic,
  keywordsByTag,
  limitsByTag,
  wechatCount,
  defaultOpen,
}: {
  topic: { id: number; name: string; interestProfile: string; tags: TagConfig[] };
  keywordsByTag: Map<number, KeywordConfig[]>;
  limitsByTag: Map<number, EngagementLimitConfig[]>;
  /** 删主题会级联删掉公众号订阅；数字来自同一个快照，不另查库。 */
  wechatCount: number;
  defaultOpen: boolean;
}) {
  const allKeywords = topic.tags.flatMap((tag) => keywordsByTag.get(tag.id) ?? []);
  // 概要里的「启用关键词」按实际会进入采集配置的数量算：标签停用时它下面的关键词也不算。
  const enabledKeywordCount = topic.tags.reduce((sum, tag) => {
    const keywords = keywordsByTag.get(tag.id) ?? [];
    return sum + (tag.enabled ? keywords.filter((keyword) => keyword.enabled).length : 0);
  }, 0);

  return (
    <details className="rounded-panel bg-surface ring-1 ring-line" open={defaultOpen}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <h2 className="min-w-0 break-words text-[15px] font-semibold text-ink">{topic.name}</h2>
        <span className="text-[12.5px] text-ink-4">
          标签 {topic.tags.length} 个 · 启用关键词 {enabledKeywordCount} 个
        </span>
        <IconChevronRight size={18} className={CHEVRON} />
      </summary>

      <div className="space-y-5 border-t border-line px-4 py-4">
        <Form method="post" className="grid items-start gap-3 sm:grid-cols-[220px_minmax(0,1fr)_auto]">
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
          <div className="flex items-start pt-0 sm:pt-[22px]">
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
            <ul className="space-y-2">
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
          <details className="rounded-tile border border-line-soft bg-surface/60">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[12.5px] font-medium text-ink-3 [&::-webkit-details-marker]:hidden">
              <IconPlus size={14} />
              添加标签
              <IconChevronRight size={14} className={CHEVRON} />
            </summary>
            <Form method="post" className="flex flex-wrap items-end gap-2 border-t border-line-soft p-3">
              <input type="hidden" name="intent" value="tag.create" />
              <input type="hidden" name="topicId" value={topic.id} />
              <div className="w-full sm:w-56">
                <Field label="新标签名称">
                  <Input name="name" required placeholder="例如：FDE" />
                </Field>
              </div>
              <Button type="submit" tone="primary">
                添加标签
              </Button>
            </Form>
          </details>
        </section>

        <details className="rounded-tile border border-line-soft bg-bg-sunk/50">
          <summary
            aria-label={`高级：${topic.name} 的删除操作`}
            className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-[12px] font-medium text-ink-3 [&::-webkit-details-marker]:hidden"
          >
            高级
            <IconChevronRight size={14} className={CHEVRON} />
          </summary>
          <div className="space-y-2 border-t border-line-soft px-2.5 py-2.5">
            <p className="text-[12.5px] leading-relaxed text-ink-3">
              删除主题「{topic.name}」会删除该主题下的 {topic.tags.length} 个标签、{allKeywords.length} 个关键词和{" "}
              {wechatCount} 个公众号，历史条目上的这些标签也会被移除。
            </p>
            <Form method="post">
              <input type="hidden" name="intent" value="topic.delete" />
              <input type="hidden" name="id" value={topic.id} />
              <Button type="submit" size="sm" tone="danger">
                删除主题
              </Button>
            </Form>
          </div>
        </details>
      </div>
    </details>
  );
}

function WechatRow({
  subscription,
  topicName,
}: {
  subscription: { id: number; topicId: number; accountName: string; accountId: string | null };
  topicName: string;
}) {
  return (
    <li className="rounded-tile bg-surface-2 ring-1 ring-line-soft">
      <details>
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
          <Badge className="max-w-full">
            <span className="min-w-0 truncate">{topicName}</span>
          </Badge>
          <span className="min-w-0 break-all text-[13px] font-medium text-ink-2">{subscription.accountName}</span>
          {subscription.accountId && (
            <span className="mono min-w-0 break-all text-[11.5px] text-ink-4">{subscription.accountId}</span>
          )}
          <IconChevronRight size={16} className={CHEVRON} />
        </summary>
        <div className="space-y-3 border-t border-line-soft px-3 py-3">
          <Form method="post" className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="intent" value="wechat.update" />
            <input type="hidden" name="id" value={subscription.id} />
            <div className="w-full sm:w-52">
              <Field label="公众号名称">
                <Input name="accountName" defaultValue={subscription.accountName} required />
              </Field>
            </div>
            <div className="w-full sm:w-44">
              <Field label="公众号 ID（可空）">
                <Input name="accountId" defaultValue={subscription.accountId ?? ""} />
              </Field>
            </div>
            <Button type="submit">保存</Button>
          </Form>
          <details className="rounded-control border border-line-soft bg-bg-sunk/40">
            <summary
              aria-label={`高级：${subscription.accountName} 的删除操作`}
              className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-[12px] font-medium text-ink-3 [&::-webkit-details-marker]:hidden"
            >
              高级
              <IconChevronRight size={14} className={CHEVRON} />
            </summary>
            <div className="space-y-2 border-t border-line-soft px-2.5 py-2.5">
              <p className="text-[12px] leading-relaxed text-ink-4">
                只删除这条监控记录，不影响已经采集的条目。
              </p>
              <Form method="post">
                <input type="hidden" name="intent" value="wechat.delete" />
                <input type="hidden" name="id" value={subscription.id} />
                <Button type="submit" size="sm" tone="danger">
                  删除公众号
                </Button>
              </Form>
            </div>
          </details>
        </div>
      </details>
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
  const topicNames = new Map(snapshot.topics.map((topic) => [topic.id, topic.name]));
  const wechatCounts = new Map<number, number>();
  for (const subscription of snapshot.wechatSubscriptions) {
    wechatCounts.set(subscription.topicId, (wechatCounts.get(subscription.topicId) ?? 0) + 1);
  }

  return (
    <AdminPage
      title="主题、标签与关键词"
      subtitle="改完立即生效：采集脚本每轮开始时通过接口读取最新配置，不需要重启服务。默认只看主题概要，展开标签再看关键词。"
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

        {snapshot.topics.map((topic, index) => (
          <TopicCard
            key={topic.id}
            topic={topic}
            keywordsByTag={keywordsByTag}
            limitsByTag={limitsByTag}
            wechatCount={wechatCounts.get(topic.id) ?? 0}
            defaultOpen={index === 0}
          />
        ))}

        <Card title="添加主题">
          <Form method="post" className="grid items-start gap-3 sm:grid-cols-[220px_minmax(0,1fr)_auto]">
            <input type="hidden" name="intent" value="topic.create" />
            <Field label="主题名称">
              <Input name="name" required placeholder="例如：AI 使用" />
            </Field>
            <Field label="兴趣画像">
              <Textarea name="interestProfile" rows={2} placeholder="可以稍后再填" />
            </Field>
            <div className="flex items-start pt-0 sm:pt-[22px]">
              <Button type="submit" tone="primary">
                添加主题
              </Button>
            </div>
          </Form>
        </Card>

        <Card
          title="监控的公众号"
          right={<span>{snapshot.wechatSubscriptions.length} 个</span>}
        >
          <p className="mb-4 text-[12.5px] leading-relaxed text-ink-3">
            公众号按主题归类；采集脚本会读取这里的账号，新文章入库后仍按所属主题判断。
          </p>
          {snapshot.wechatSubscriptions.length === 0 ? (
            <p className="mb-4 text-[12.5px] text-ink-4">还没有监控任何公众号。</p>
          ) : (
            <ul className="mb-4 space-y-2">
              {snapshot.wechatSubscriptions.map((subscription) => (
                <WechatRow
                  key={subscription.id}
                  subscription={subscription}
                  // 外键是级联删除，订阅存在时所属主题一定还在。
                  topicName={topicNames.get(subscription.topicId)!}
                />
              ))}
            </ul>
          )}
          <details className="rounded-tile border border-line-soft bg-bg-sunk/40">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[12.5px] font-medium text-ink-3 [&::-webkit-details-marker]:hidden">
              <IconPlus size={14} />
              添加公众号
              <IconChevronRight size={14} className={CHEVRON} />
            </summary>
            <div className="border-t border-line-soft p-3">
              {snapshot.topics.length === 0 ? (
                <p className="text-[12.5px] text-ink-4">先添加一个主题，再添加公众号。</p>
              ) : (
                <Form method="post" className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="intent" value="wechat.create" />
                  <div className="w-full sm:w-52">
                    <Field label="所属主题">
                      <Select name="topicId">
                        {snapshot.topics.map((topic) => (
                          <option key={topic.id} value={topic.id}>
                            {topic.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                  <div className="w-full sm:w-52">
                    <Field label="公众号名称">
                      <Input name="accountName" required placeholder="例如：少数派" />
                    </Field>
                  </div>
                  <div className="w-full sm:w-44">
                    <Field label="公众号 ID（可空）">
                      <Input name="accountId" placeholder="例如：sspai" />
                    </Field>
                  </div>
                  <Button type="submit" tone="primary">
                    添加公众号
                  </Button>
                </Form>
              )}
            </div>
          </details>
        </Card>

        <Card title="模型设置">
          <Form method="post" className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="intent" value="model.pickMinScore" />
            <div className="w-full sm:w-56">
              <Field label="精选门槛（排序分百分制）" hint="0–100 的整数，默认 75">
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  name="pickMinScore"
                  defaultValue={snapshot.pickMinScore}
                  required
                />
              </Field>
            </div>
            <Button type="submit">保存模型设置</Button>
          </Form>
          <p className="mt-3 text-[12px] leading-relaxed text-ink-4">
            排序分达到门槛或点过 👍 的条目进入精选；修改后立即生效，不重新调用模型。
          </p>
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
            <div className="w-64">
              <Field label="时效门槛（发布超过 N 天淘汰）">
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  step={1}
                  name="maxAgeDays"
                  defaultValue={snapshot.settings.maxAgeDays}
                />
              </Field>
            </div>
            <Button type="submit">保存设置</Button>
          </Form>
          <p className="mt-3 text-[12px] leading-relaxed text-ink-4">
            发布时间早于 N 天的条目判为超出范围，默认 20；修改后立即重判已有条目。
          </p>
        </Card>
      </div>
    </AdminPage>
  );
}
