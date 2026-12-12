import { data, Form, redirect, useActionData, useLoaderData } from "react-router";
import type { ActionFunctionArgs, MetaFunction } from "react-router";
import {
  AdminPage,
  Button,
  Card,
  Empty,
  Field,
  Input,
  Select,
} from "../../components/admin/ui";
import { getDatabase } from "../../../src/server/database.ts";
import {
  createRule,
  deleteRule,
  readRules,
  RuleError,
  updateRule,
} from "../../../src/server/rules.ts";
import type { MatchType, RuleKind, RuleRecord, RuleScope } from "../../../src/server/rules.ts";

export const meta: MetaFunction = () => [{ title: "屏蔽规则 · Glean 后台" }];

const MATCH_LABELS: Record<MatchType, string> = {
  keyword: "关键词",
  regex: "正则",
  author: "作者名",
};

const SCOPE_LABELS: Record<RuleScope, string> = {
  all: "全部信源",
  bilibili: "B站",
  x: "X",
  wechat: "公众号",
  manual: "手动添加",
};

const MATCH_OPTIONS: MatchType[] = ["keyword", "regex", "author"];
const SCOPE_OPTIONS: RuleScope[] = ["all", "bilibili", "x", "wechat", "manual"];

export async function loader() {
  return readRules(getDatabase());
}

/** 页面只做表单到服务函数的映射；校验、重判和错误提示都在 src/server/rules.ts 里一份。 */
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const kind = String(form.get("kind") ?? "");
  const db = getDatabase();
  try {
    switch (intent) {
      case "rule.create":
        createRule(db, {
          kind,
          matchType: String(form.get("matchType") ?? ""),
          pattern: String(form.get("pattern") ?? ""),
          scope: String(form.get("scope") ?? "all"),
          enabled: form.get("enabled") !== "0",
        });
        break;
      case "rule.update":
        updateRule(db, kind, form.get("id"), {
          matchType: String(form.get("matchType") ?? ""),
          pattern: String(form.get("pattern") ?? ""),
          scope: String(form.get("scope") ?? "all"),
          enabled: form.get("enabled") !== "0",
        });
        break;
      case "rule.toggle":
        updateRule(db, kind, form.get("id"), { enabled: form.get("enabled") === "1" });
        break;
      case "rule.delete":
        deleteRule(db, kind, form.get("id"));
        break;
      default:
        throw new RuleError(400, "invalid_rule", "未知的操作");
    }
    return redirect("/admin/rules");
  } catch (error) {
    if (error instanceof RuleError) return data({ error: error.message }, { status: error.status });
    throw error;
  }
}

function MatchSelect({ value }: { value: MatchType }) {
  return (
    <Select name="matchType" defaultValue={value}>
      {MATCH_OPTIONS.map((option) => (
        <option key={option} value={option}>
          {MATCH_LABELS[option]}
        </option>
      ))}
    </Select>
  );
}

function ScopeSelect({ value }: { value: RuleScope }) {
  return (
    <Select name="scope" defaultValue={value}>
      {SCOPE_OPTIONS.map((option) => (
        <option key={option} value={option}>
          {SCOPE_LABELS[option]}
        </option>
      ))}
    </Select>
  );
}

function RuleRow({ kind, rule }: { kind: RuleKind; rule: RuleRecord }) {
  return (
    <li className="space-y-3 rounded-tile bg-surface-2 p-3 ring-1 ring-line-soft">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="chip">{MATCH_LABELS[rule.matchType]}</span>
          <span className="chip">{SCOPE_LABELS[rule.scope]}</span>
          <span className={`chip ${rule.enabled ? "text-ok" : "text-ink-4"}`}>
            {rule.enabled ? "启用中" : "已停用"}
          </span>
        </div>
        <span className={`chip ${kind === "block" && rule.hitCount > 0 ? "text-hot" : ""}`}>
          {kind === "block" ? `命中 ${rule.hitCount} 条` : "例外优先"}
        </span>
      </div>

      <Form method="post" className="grid gap-3 sm:grid-cols-[112px_1fr_128px_96px_auto]">
        <input type="hidden" name="intent" value="rule.update" />
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="id" value={rule.id} />
        <Field label="匹配方式">
          <MatchSelect value={rule.matchType} />
        </Field>
        <Field label="匹配内容">
          <Input name="pattern" defaultValue={rule.pattern} required maxLength={500} className="mono" />
        </Field>
        <Field label="生效范围">
          <ScopeSelect value={rule.scope} />
        </Field>
        <Field label="状态">
          <Select name="enabled" defaultValue={rule.enabled ? "1" : "0"}>
            <option value="1">启用</option>
            <option value="0">停用</option>
          </Select>
        </Field>
        <div className="flex items-end">
          <Button type="submit">保存</Button>
        </div>
      </Form>

      <div className="flex flex-wrap items-center gap-2 border-t border-line-soft pt-2.5">
        <Form method="post">
          <input type="hidden" name="intent" value="rule.toggle" />
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="id" value={rule.id} />
          <input type="hidden" name="enabled" value={rule.enabled ? "0" : "1"} />
          <Button type="submit" size="sm">
            {rule.enabled ? "停用" : "启用"}
          </Button>
        </Form>
        <Form method="post">
          <input type="hidden" name="intent" value="rule.delete" />
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="id" value={rule.id} />
          <Button type="submit" size="sm" tone="danger">
            删除
          </Button>
        </Form>
        <span className="text-[12px] text-ink-4">改动会立刻重判库里已有的条目。</span>
      </div>
    </li>
  );
}

function RuleSection({
  kind,
  title,
  description,
  rules,
}: {
  kind: RuleKind;
  title: string;
  description: string;
  rules: RuleRecord[];
}) {
  const isBlock = kind === "block";
  return (
    <Card title={title} right={<span className="text-[12px] text-ink-4">{rules.length} 条</span>}>
      <p className="mb-4 text-[12.5px] leading-relaxed text-ink-3">{description}</p>

      {rules.length === 0 ? (
        <Empty>还没有{isBlock ? "屏蔽" : "例外"}规则。</Empty>
      ) : (
        <ul className="space-y-3">
          {rules.map((rule) => (
            <RuleRow key={rule.id} kind={kind} rule={rule} />
          ))}
        </ul>
      )}

      <Form
        method="post"
        className="mt-4 grid gap-3 rounded-tile bg-bg-sunk/50 p-3 ring-1 ring-line-soft sm:grid-cols-[112px_1fr_128px_96px_auto]"
      >
        <input type="hidden" name="intent" value="rule.create" />
        <input type="hidden" name="kind" value={kind} />
        <Field label="匹配方式">
          <MatchSelect value="keyword" />
        </Field>
        <Field label={isBlock ? "屏蔽内容" : "放行内容"}>
          <Input
            name="pattern"
            required
            maxLength={500}
            placeholder={isBlock ? "例如：抽奖、^广告[:：]、UP 名字" : "例如：限时好价"}
            className="mono"
          />
        </Field>
        <Field label="生效范围">
          <ScopeSelect value="all" />
        </Field>
        <Field label="状态">
          <Select name="enabled" defaultValue="1">
            <option value="1">启用</option>
            <option value="0">停用</option>
          </Select>
        </Field>
        <div className="flex items-end">
          <Button type="submit" tone="primary">
            添加
          </Button>
        </div>
      </Form>
    </Card>
  );
}

export default function AdminRules() {
  const snapshot = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();

  return (
    <AdminPage
      title="屏蔽规则"
      subtitle="命中屏蔽规则的条目会离开信息流并保留在落选列表；例外规则优先，可以把误伤的条目救回来。"
    >
      {actionData?.error ? (
        <p role="alert" className="mb-4 rounded-control bg-hot-soft px-3 py-2 text-[13px] text-hot">
          {actionData.error}
        </p>
      ) : null}

      <p className="mb-5 text-[12.5px] leading-relaxed text-ink-4">
        关键词和正则匹配标题、简介；作者名只做精确匹配。匹配不区分大小写。正则最长 500 个字符，
        嵌套量词（如 <span className="mono">(a+)+</span>）会被拒绝，以免拖慢重判。
      </p>

      <div className="space-y-6">
        <RuleSection
          kind="block"
          title="屏蔽规则"
          description="命中任意一条启用中的屏蔽规则就会被丢弃，并留下是哪条规则命中的记录。"
          rules={snapshot.block}
        />
        <RuleSection
          kind="exception"
          title="例外规则"
          description="只要命中任意一条启用中的例外规则，即使同时命中屏蔽规则也不会被丢弃。"
          rules={snapshot.exception}
        />
      </div>
    </AdminPage>
  );
}
