import type { ActionFunctionArgs, MetaFunction } from "react-router";
import { data, Form, Link, useActionData, useNavigation } from "react-router";
import { getDatabase } from "../../src/server/database.ts";
import { createManualItem, ManualItemError } from "../../src/server/manual.ts";
import { PhoneBar } from "../components/shell/SiteShell";
import { buttonClass } from "../components/ui/Controls";

export const meta: MetaFunction = () => [{ title: "手动添加链接 · Glean" }];

const INPUT =
  "w-full rounded-control bg-surface px-3 py-2 text-[13.5px] text-ink ring-1 ring-line-strong outline-none transition-shadow placeholder:text-ink-4 focus:ring-2 focus:ring-accent";

/** 页面 action 和接口共用 createManualItem；这里只负责表单取值和把错误翻成页面状态。 */
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const url = String(form.get("url") ?? "");
  const title = String(form.get("title") ?? "");

  try {
    const { id } = createManualItem(getDatabase(), { url, title });
    return { ok: true as const, itemId: id, url, title };
  } catch (error) {
    if (error instanceof ManualItemError) {
      return data(
        { ok: false as const, error: error.code, message: error.message, itemId: error.itemId, url, title },
        { status: error.status },
      );
    }
    throw error;
  }
}

export default function Submit() {
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const submitting = navigation.state === "submitting";

  return (
    <div className="pb-10">
      <PhoneBar back={{ to: "/", label: "新料" }} title="手动添加链接" />

      <div className="mx-auto w-full max-w-[560px] pt-4 lg:pt-2">
        <section className="card px-4 py-5 lg:px-7 lg:py-7">
          <h1 className="hidden text-[24px] font-semibold tracking-tight text-ink lg:block">手动添加链接</h1>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-3">
            粘贴一个网址，条目会以「手动添加」收进新料。标题可以不填，留空时先用网址代替。
          </p>

          {actionData?.ok ? (
            <div role="status" className="mt-5 rounded-control bg-ok-soft px-3 py-2 text-[13px] text-ok-ink">
              已添加。
              <Link to={`/items/${actionData.itemId}`} className="ml-1 font-medium underline underline-offset-2">
                查看条目详情
              </Link>
            </div>
          ) : null}

          {actionData && !actionData.ok ? (
            <div role="alert" className="mt-5 rounded-control bg-hot-soft px-3 py-2 text-[13px] text-hot">
              {actionData.message}
              {actionData.error === "duplicate" && actionData.itemId !== undefined ? (
                <Link to={`/items/${actionData.itemId}`} className="ml-1 font-medium underline underline-offset-2">
                  查看已有条目
                </Link>
              ) : null}
            </div>
          ) : null}

          <Form method="post" className="mt-6 space-y-4">
            <label className="block">
              <span className="mb-1 block text-[12.5px] font-medium text-ink-2">网址</span>
              <input
                name="url"
                type="text"
                required
                autoFocus
                inputMode="url"
                placeholder="https://example.com/article"
                defaultValue={actionData?.url ?? ""}
                className={INPUT}
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-[12.5px] font-medium text-ink-2">
                标题 <span className="font-normal text-ink-4">（可选）</span>
              </span>
              <input
                name="title"
                type="text"
                maxLength={500}
                placeholder="留空时用网址作为标题"
                defaultValue={actionData?.title ?? ""}
                className={INPUT}
              />
            </label>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button type="submit" disabled={submitting} className={buttonClass("primary", "lg")}>
                {submitting ? "添加中…" : "添加到新料"}
              </button>
              <span className="text-[12px] text-ink-4">同一个网址只会保存一次，重复添加会提示已存在。</span>
            </div>
          </Form>
        </section>
      </div>
    </div>
  );
}
