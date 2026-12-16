import type { FeedView } from "./api";

interface FeedViewCopy {
  title: string;
  emptyText: string;
}

/** Tab 标题、页面顶栏和空态共用一份文案，改标签名时不用三处同步。 */
export const FEED_VIEW_COPY: Record<FeedView, FeedViewCopy> = {
  fresh: { title: "情报", emptyText: "还没有情报" },
  liked: { title: "精选", emptyText: "还没有精选条目" },
  saved: { title: "稍后读", emptyText: "还没有收藏的条目" },
  rejected: { title: "落选", emptyText: "还没有落选条目" },
};
