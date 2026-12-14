import { Form } from "react-router";
import { FEEDBACK_REASON_MAX_LENGTH } from "../../../src/server/feedback.ts";
import { quietButtonClass } from "../ui/Controls";

/**
 * 信息流卡片里的反馈入口：默认折叠，点开才有原因和 👍/👎。
 * 情报和精选共用一份，提交地址默认是当前路由，筛选参数因此不会丢。
 */
export function FeedbackForm({
  itemId,
  upTitle = "离开情报，进入精选",
  downTitle = "离开情报，归入落选列表",
  upLabel = "👍 有用",
  downLabel = "👎 没用",
}: {
  itemId: number;
  upTitle?: string;
  downTitle?: string;
  upLabel?: string;
  downLabel?: string;
}) {
  return (
    <details className="min-w-0">
      <summary className="ml-auto flex w-fit cursor-pointer list-none items-center rounded-full px-2 py-1 text-[12px] text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink-2 [&::-webkit-details-marker]:hidden">
        反馈
      </summary>
      {/* preventScrollReset：提交后当前路由重新渲染，不要让 ScrollRestoration 把页面拉回顶部。 */}
      <Form
        method="post"
        preventScrollReset
        className="mt-2 flex flex-wrap items-center gap-2 rounded-tile bg-bg-sunk/50 p-2 ring-1 ring-line-soft"
      >
        <input type="hidden" name="itemId" value={itemId} />
        <input
          type="text"
          name="reason"
          maxLength={FEEDBACK_REASON_MAX_LENGTH}
          placeholder="可选：一句原因"
          aria-label="反馈原因"
          className="h-8 min-w-[140px] flex-1 rounded-full bg-surface px-3 text-[12.5px] text-ink ring-1 ring-line-strong outline-none transition-shadow placeholder:text-ink-4 focus:ring-2 focus:ring-accent"
        />
        <button type="submit" name="verdict" value="up" className={quietButtonClass} title={upTitle}>
          {upLabel}
        </button>
        <button type="submit" name="verdict" value="down" className={quietButtonClass} title={downTitle}>
          {downLabel}
        </button>
      </Form>
    </details>
  );
}
