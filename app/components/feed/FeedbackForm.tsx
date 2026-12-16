import { useState, type SubmitEvent } from "react";
import { FEEDBACK_REASON_MAX_LENGTH } from "../../../src/server/feedback.ts";
import { quietButtonClass } from "../ui/Controls";

type FeedbackVerdict = "up" | "down";

/**
 * 信息流卡片里的反馈入口：默认折叠，点开才有原因和 👍/👎。
 * 提交走 JSON 接口而不是路由表单，避免 redirect 后整页 loader 重拉；成功后由列表决定条目去留。
 */
export function FeedbackForm({
  itemId,
  upTitle = "离开情报，进入精选",
  downTitle = "离开情报，归入落选列表",
  upLabel = "👍 有用",
  downLabel = "👎 没用",
  onSubmitted,
}: {
  itemId: number;
  upTitle?: string;
  downTitle?: string;
  upLabel?: string;
  downLabel?: string;
  onSubmitted?: (verdict: FeedbackVerdict) => void;
}) {
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState<FeedbackVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (verdict: FeedbackVerdict, reason: string) => {
    if (pending) return;
    const previous = submitted;
    // 先切本地状态让按钮立刻有反应；失败时回滚并保留原因输入框内容。
    setSubmitted(verdict);
    setPending(true);
    setError(null);
    const trimmed = reason.trim();
    try {
      const response = await fetch(`/api/items/${itemId}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(trimmed ? { verdict, reason: trimmed } : { verdict }),
      });
      if (!response.ok) {
        let message = `提交失败（${response.status}）`;
        try {
          const body = (await response.json()) as { message?: string; error?: string };
          message = body.message ?? body.error ?? message;
        } catch {
          // 非 JSON 错误保留状态码文案。
        }
        throw new Error(message);
      }
      onSubmitted?.(verdict);
    } catch (reason) {
      setSubmitted(previous);
      setError(reason instanceof Error ? reason.message : "提交失败，请重试");
    } finally {
      setPending(false);
    }
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const submitter = event.nativeEvent.submitter as HTMLButtonElement | null;
    const verdict: FeedbackVerdict = submitter?.value === "down" ? "down" : "up";
    void submit(verdict, String(new FormData(form).get("reason") ?? ""));
  };

  return (
    <details className="min-w-0">
      <summary
        aria-label="反馈"
        className="ml-auto flex w-fit cursor-pointer list-none items-center gap-1 rounded-full px-2 py-1 text-[12px] text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-bg [&::-webkit-details-marker]:hidden"
      >
        反馈
      </summary>
      <form
        onSubmit={handleSubmit}
        className="mt-2 flex flex-wrap items-center gap-2 rounded-tile bg-bg-sunk/50 p-2 ring-1 ring-line-soft"
      >
        <input
          type="text"
          name="reason"
          maxLength={FEEDBACK_REASON_MAX_LENGTH}
          placeholder="可选：一句原因"
          aria-label="反馈原因"
          disabled={pending}
          className="h-8 min-w-[140px] flex-1 rounded-full bg-surface px-3 text-[12.5px] text-ink ring-1 ring-line-strong outline-none transition-shadow placeholder:text-ink-4 focus:ring-2 focus:ring-accent disabled:opacity-60"
        />
        <button
          type="submit"
          name="verdict"
          value="up"
          disabled={pending}
          className={`${quietButtonClass} disabled:opacity-55`}
          title={upTitle}
          aria-pressed={submitted === "up"}
        >
          {upLabel}
        </button>
        <button
          type="submit"
          name="verdict"
          value="down"
          disabled={pending}
          className={`${quietButtonClass} disabled:opacity-55`}
          title={downTitle}
          aria-pressed={submitted === "down"}
        >
          {downLabel}
        </button>
        {submitted ? (
          <span className="w-full text-right text-[12px] text-ink-3" aria-live="polite">
            {pending ? "提交中…" : `已提交：${submitted === "up" ? "👍 有用" : "👎 没用"}`}
          </span>
        ) : null}
        {error ? (
          <span role="alert" className="w-full text-right text-[12px] text-hot">
            {error}
          </span>
        ) : null}
      </form>
    </details>
  );
}
