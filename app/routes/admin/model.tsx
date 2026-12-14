import { Form, data, redirect, useActionData, useLoaderData } from "react-router";
import type { ActionFunctionArgs } from "react-router";
import { getDatabase } from "../../../src/server/database.ts";
import {
  ModelSettingsError,
  readModelSettings,
  updateModelSettings,
} from "../../../src/server/model-settings.ts";
import { AdminPage, Button, Card, Field, Input, Textarea } from "../../components/admin/ui";

export async function loader() {
  return readModelSettings(getDatabase());
}

function text(form: FormData, name: string): string {
  return String(form.get(name) ?? "");
}

/** 空值交给 zod 拒绝，不能悄悄变成 0。 */
function numeric(form: FormData, name: string): number {
  const raw = text(form, name).trim();
  return raw === "" ? Number.NaN : Number(raw);
}

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  try {
    updateModelSettings(getDatabase(), {
      screeningPrompt: text(form, "screeningPrompt"),
      scoringPrompt: text(form, "scoringPrompt"),
      isAdMax: numeric(form, "isAdMax"),
      fitMin: numeric(form, "fitMin"),
      actionableMin: numeric(form, "actionableMin"),
      scoreWeight: numeric(form, "scoreWeight"),
      freshnessWeight: numeric(form, "freshnessWeight"),
      freshnessHalfLifeDays: numeric(form, "freshnessHalfLifeDays"),
      pickMinScore: numeric(form, "pickMinScore"),
    });
    return redirect("/admin/model");
  } catch (error) {
    if (error instanceof ModelSettingsError) return data({ error: error.message }, { status: error.status });
    throw error;
  }
}

export default function AdminModel() {
  const settings = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();

  return (
    <AdminPage
      title="模型判断"
      subtitle="达标线、精选门槛和排序权重立即作用于已有判断；提示词每次保存都升一版，保存后下一轮判断使用新版本。"
    >
      {actionData?.error ? (
        <p role="alert" className="mb-4 rounded-control bg-hot-soft px-3 py-2 text-[13px] text-hot">
          {actionData.error}
        </p>
      ) : null}

      <Form method="post" className="space-y-6">
        <Card title="达标线">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="广告概率上限（低于才算通过）" hint="默认 0.5，范围 0–1">
              <Input type="number" name="isAdMax" min={0} max={1} step="0.01" defaultValue={settings.isAdMax} required />
            </Field>
            <Field label="贴合兴趣最低分" hint="0–3 的整数，默认 2">
              <Input type="number" name="fitMin" min={0} max={3} step={1} defaultValue={settings.fitMin} required />
            </Field>
            <Field label="可照做最低分" hint="0–3 的整数，默认 1">
              <Input
                type="number"
                name="actionableMin"
                min={0}
                max={3}
                step={1}
                defaultValue={settings.actionableMin}
                required
              />
            </Field>
          </div>
          <p className="mt-3 text-[12px] leading-relaxed text-ink-4">
            达标 = 初筛通过（广告概率低于上限且选出了主题）且打分两项都过线。修改后立即重算已有条目，不重新调用模型。
          </p>
        </Card>

        <Card title="精选">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="精选门槛（排序分百分制）" hint="0–100 整数，默认 75">
              <Input
                type="number"
                name="pickMinScore"
                min={0}
                max={100}
                step={1}
                defaultValue={settings.pickMinScore}
                required
              />
            </Field>
          </div>
          <p className="mt-3 text-[12px] leading-relaxed text-ink-4">
            排序分百分制整数达到门槛或点过 👍 的条目进入精选；模型已判落选且没有 👍 的条目不会进入。修改后立即生效，不重新调用模型。
          </p>
        </Card>

        <Card title="排序">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="打分权重" hint="0–1，与新鲜度权重之和必须是 1">
              <Input
                type="number"
                name="scoreWeight"
                min={0}
                max={1}
                step="0.01"
                defaultValue={settings.scoreWeight}
                required
              />
            </Field>
            <Field label="新鲜度权重" hint="0–1，与打分权重之和必须是 1">
              <Input
                type="number"
                name="freshnessWeight"
                min={0}
                max={1}
                step="0.01"
                defaultValue={settings.freshnessWeight}
                required
              />
            </Field>
            <Field label="新鲜度半衰期（天）" hint="必须大于 0，默认 14">
              <Input
                type="number"
                name="freshnessHalfLifeDays"
                min={0.01}
                step="0.01"
                defaultValue={settings.freshnessHalfLifeDays}
                required
              />
            </Field>
          </div>
          <p className="mt-3 text-[12px] leading-relaxed text-ink-4">
            排序分 = 打分权重 × (贴合兴趣 + 可照做) / 6 + 新鲜度权重 × exp(−发布天数 / 半衰期)。发布时间未知时按入库时间。
          </p>
        </Card>

        <Card title="初筛提示词" right={<span className="chip num">第 {settings.screeningPromptVersion} 版</span>}>
          <Field label="固定部分" hint="主题兴趣画像由程序逐条追加在后面；内容相同也会升版本（一次保存算一版）">
            <Textarea
              name="screeningPrompt"
              rows={16}
              defaultValue={settings.screeningPrompt}
              className="min-h-[360px] font-mono text-[12.5px]"
              required
            />
          </Field>
        </Card>

        <Card title="打分提示词" right={<span className="chip num">第 {settings.scoringPromptVersion} 版</span>}>
          <Field
            label="固定部分"
            hint="程序会自动追加该主题兴趣画像和最近 20 条反馈原因；一次调用同时产出评分和推荐理由，提示词里要写清推荐语的要求；内容相同也会升版本（一次保存算一版）"
          >
            <Textarea
              name="scoringPrompt"
              rows={12}
              defaultValue={settings.scoringPrompt}
              className="min-h-[240px] font-mono text-[12.5px]"
              required
            />
          </Field>
        </Card>

        <div className="flex items-center gap-3">
          <Button type="submit" tone="primary">
            保存全部设置
          </Button>
          <p className="text-[12px] text-ink-4">保存后立即生效，不需要重启服务。</p>
        </div>
      </Form>
    </AdminPage>
  );
}
