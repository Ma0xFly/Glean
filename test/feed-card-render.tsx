import { createElement } from "react";
import { createRoutesStub } from "react-router";
import { renderToStaticMarkup } from "react-dom/server";
import type { FeedItem } from "../src/server/feed.ts";
import { FeedCard } from "../app/components/feed/Feed.tsx";

interface ElementLike {
  type: unknown;
  props: Record<string, unknown>;
}

function findElement(node: unknown, predicate: (element: ElementLike) => boolean): ElementLike | undefined {
  if (node === null || node === undefined || typeof node === "boolean" || typeof node === "string") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return undefined;
  }
  if (typeof node !== "object") return undefined;
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (!element.props) return undefined;
  const current = { type: element.type, props: element.props };
  if (predicate(current)) return current;
  return findElement(element.props.children, predicate);
}

export interface FeedCardHarness {
  initialMarkup: string;
  clickTitleLink(event: { defaultPrevented: boolean; preventDefault(): void }): unknown;
  rerenderMarkup(): string;
}

// 渲染器、Router 和组件在同一个模块图里，避免出现两份 React context（同 sheet-render）。
// 卡片里有收藏 Form，需要数据路由的 context，不能用只有链接能力的 MemoryRouter。
export function openFeedCard(item: FeedItem): FeedCardHarness {
  const initialTree = FeedCard({ item });
  const initialStub = createRoutesStub([{ path: "/", Component: () => initialTree }]);
  const initialMarkup = renderToStaticMarkup(createElement(initialStub));
  const anchor = findElement(initialTree, (element) => element.type === "a" && element.props.href === item.url);
  if (!anchor) throw new Error("标题外链没有渲染出来");
  const onClick = anchor.props.onClick;
  if (typeof onClick !== "function") throw new Error("标题外链缺少点击处理器");
  return {
    initialMarkup,
    clickTitleLink(event) {
      return (onClick as (target: typeof event) => unknown)(event);
    },
    rerenderMarkup() {
      const tree = FeedCard({ item });
      const stub = createRoutesStub([{ path: "/", Component: () => tree }]);
      return renderToStaticMarkup(createElement(stub));
    },
  };
}
