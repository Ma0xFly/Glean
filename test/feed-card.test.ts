import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";
import type { FeedItem } from "../src/server/feed.ts";
import type { FeedCardHarness } from "./feed-card-render.tsx";

const FEED_CARD_PATH = "/app/components/feed/Feed.tsx";
const MOCK_IMPORT = "/@test-feed-card-react";
const MOCK_REACT_ID = "\0test-feed-card-react";

const ITEM: FeedItem = {
  id: 42,
  source: "bilibili",
  collectionMethod: "keyword",
  searchTerm: null,
  collectionConditions: null,
  url: "https://example.com/title-link",
  title: "标题外链条目",
  author: null,
  publishedAt: null,
  firstSeenAt: "2026-12-15T00:00:00.000Z",
  summary: null,
  recommendation: null,
  recommendable: false,
  engagement: null,
  tags: [],
  topicId: null,
  topicName: null,
  score: null,
  bookmarked: false,
  read: false,
};

test("点标题外链先本地置已读再发 keepalive POST，不拦截新标签页跳转", async (t) => {
  const order: string[] = [];
  let state: boolean | undefined;
  let initialized = false;
  const globalRecord = globalThis as Record<string, unknown>;
  globalRecord.__gleanFeedCardUseState = (initial: boolean) => {
    if (!initialized) {
      state = initial;
      initialized = true;
    }
    const setState = (next: boolean | ((previous: boolean) => boolean)) => {
      order.push("local");
      state = typeof next === "function" ? next(state ?? false) : next;
    };
    return [state, setState];
  };

  const fetchCalls: { input: unknown; init: RequestInit | undefined }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    order.push("fetch");
    fetchCalls.push({ input, init });
    return Promise.reject(new Error("offline"));
  }) as typeof fetch;

  const vite = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
    plugins: [
      {
        name: "test-mock-feed-card-hooks",
        enforce: "pre",
        resolveId(source) {
          if (source === MOCK_IMPORT) return MOCK_REACT_ID;
          return null;
        },
        transform(code, id) {
          if (!id.includes(FEED_CARD_PATH)) return null;
          return code.replace(/from\s+["']react["']/, `from "${MOCK_IMPORT}"`);
        },
        load(id) {
          if (id !== MOCK_REACT_ID) return null;
          return [
            'export { useEffect, useRef } from "react";',
            "export function useState(initial) { return globalThis.__gleanFeedCardUseState(initial); }",
          ].join("\n");
        },
      },
    ],
  });

  t.after(async () => {
    globalThis.fetch = originalFetch;
    delete globalRecord.__gleanFeedCardUseState;
    await vite.close();
  });

  const { openFeedCard } = (await vite.ssrLoadModule("/test/feed-card-render.tsx")) as {
    openFeedCard: (item: FeedItem) => FeedCardHarness;
  };

  const card = openFeedCard(ITEM);
  assert.ok(!card.initialMarkup.includes("bg-read-bg"), "未读卡片初始不带已读底色");
  assert.ok(!card.initialMarkup.includes('<span class="sr-only">已读</span>'));

  type ClickEvent = { defaultPrevented: boolean; preventDefault(): void };
  const event: ClickEvent = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  const returned = card.clickTitleLink(event);
  assert.equal(returned, undefined, "点击处理器不等待请求，也不拦截默认跳转");
  assert.equal(event.defaultPrevented, false, "不 preventDefault，新标签页照常打开");
  assert.deepEqual(order, ["local", "fetch"], "先同步把本地状态置为已读，再发请求");
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0]!.input, `/api/items/${ITEM.id}/read`);
  assert.equal(fetchCalls[0]!.init?.method, "POST");
  assert.equal(fetchCalls[0]!.init?.keepalive, true);

  const afterMarkup = card.rerenderMarkup();
  assert.ok(afterMarkup.includes("bg-read-bg"), "点击后当前卡片立刻带已读底色");
  assert.ok(afterMarkup.includes("card-read"));
  assert.ok(afterMarkup.includes("text-read-ink"));
  assert.ok(afterMarkup.includes('<span class="sr-only">已读</span>'), "点击后立刻有读屏已读提示");

  // 请求失败的 rejection 已被 catch；等一个微任务确认没有未处理拒绝。
  await Promise.resolve();
});
