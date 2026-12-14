import { Form } from "react-router";
import { IconBookmark } from "../icons";

/**
 * 卡片和详情共用的收藏入口：提交到当前路由的 action 后就地重读，不整页跳转。
 * intent 把收藏和反馈两条提交路径分开，避免同一表单地址下两种写入互相误判。
 */
export function BookmarkButton({ itemId, bookmarked }: { itemId: number; bookmarked: boolean }) {
  const label = bookmarked ? "已收藏" : "收藏";
  return (
    <Form method="post" preventScrollReset className="shrink-0">
      <input type="hidden" name="intent" value="bookmark" />
      <input type="hidden" name="itemId" value={itemId} />
      <button
        type="submit"
        aria-label={label}
        title={label}
        aria-pressed={bookmarked}
        className={`inline-flex size-8 shrink-0 items-center justify-center rounded-full border transition-colors active:scale-[0.98] ${
          bookmarked
            ? "border-accent bg-accent-soft text-accent"
            : "border-line-strong bg-surface text-ink-3 hover:border-ink-4 hover:text-ink"
        }`}
      >
        <IconBookmark size={16} fill={bookmarked ? "currentColor" : "none"} />
      </button>
    </Form>
  );
}
