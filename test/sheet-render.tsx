import { createElement } from "react";
import { MemoryRouter } from "react-router";
import { renderToStaticMarkup } from "react-dom/server";
import type { FeedTopic } from "../src/server/feed.ts";
import { FeedFilterSheet } from "../app/components/feed/Feed.tsx";

export interface FilterSheetRenderProps {
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
}

// 手机筛选面板只在客户端打开，页面 SSR 拿不到它的标记；测试经 Vite 单独渲染这一块。
// 渲染器、Router 和组件在同一个模块图里，避免出现两份 React context。
export function renderFilterSheet(props: FilterSheetRenderProps): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(FeedFilterSheet, { open: true, onClose() {}, ...props }),
    ),
  );
}
