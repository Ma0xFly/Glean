import { useEffect, useState } from "react";
import { IconBookmark } from "../icons";

/**
 * 卡片和详情共用的收藏入口：直接走 JSON 接口并乐观更新本地状态，
 * 不再用路由表单触发 loader 整包重拉；失败时回滚并给出可见提示。
 */
export function BookmarkButton({
  itemId,
  bookmarked: initialBookmarked,
  onChange,
}: {
  itemId: number;
  bookmarked: boolean;
  /** 服务端确认后通知父级；稍后读页据此把取消收藏的条目从当前列表移除，不必重拉 loader。 */
  onChange?: (bookmarked: boolean) => void;
}) {
  const [bookmarked, setBookmarked] = useState(initialBookmarked);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // loader 数据更新（例如换页、详情重载）时同步服务端状态；本地乐观值只在请求期间领先。
  useEffect(() => {
    setBookmarked(initialBookmarked);
  }, [initialBookmarked]);

  const toggle = async () => {
    if (pending) return;
    const previous = bookmarked;
    const next = !previous;
    // 先切图标让点击立刻有反馈；接口失败时回滚，避免卡片和稍后读列表出现假状态。
    setBookmarked(next);
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/items/${itemId}/bookmark`, {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        let message = `收藏失败（${response.status}）`;
        try {
          const body = (await response.json()) as { message?: string; error?: string };
          message = body.message ?? body.error ?? message;
        } catch {
          // 非 JSON 错误页保留状态码文案。
        }
        throw new Error(message);
      }
      const payload = (await response.json()) as { itemId?: number; bookmarked?: boolean };
      const confirmed = typeof payload.bookmarked === "boolean" ? payload.bookmarked : next;
      setBookmarked(confirmed);
      onChange?.(confirmed);
    } catch (reason) {
      setBookmarked(previous);
      setError(reason instanceof Error ? reason.message : "收藏失败，请重试");
    } finally {
      setPending(false);
    }
  };

  const label = bookmarked ? "已收藏" : "收藏";
  return (
    <span className="inline-flex shrink-0 flex-col items-end gap-1">
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={pending}
        aria-label={label}
        title={label}
        aria-pressed={bookmarked}
        aria-busy={pending}
        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-bg disabled:opacity-60 ${
          bookmarked
            ? "border-accent/35 bg-accent-soft text-accent hover:bg-accent-soft/80"
            : "border-transparent text-ink-3 hover:bg-bg-sunk hover:text-ink"
        }`}
      >
        <IconBookmark size={15} fill={bookmarked ? "currentColor" : "none"} />
        <span>{label}</span>
      </button>
      {error ? (
        <span role="alert" className="max-w-[12em] text-right text-[11px] leading-tight text-hot">
          {error}
        </span>
      ) : null}
    </span>
  );
}
