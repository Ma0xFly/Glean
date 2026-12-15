import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "reads-test-token";

interface JsonResult<T> {
  status: number;
  body: T;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<JsonResult<T>> {
  const response = await fetch(url, init);
  return { status: response.status, body: (await response.json()) as T };
}

interface IngestResponse {
  inserted: number;
  results: { id: number | null }[];
}

async function push(server: TestServer, source: string, items: Record<string, unknown>[]): Promise<JsonResult<IngestResponse>> {
  return requestJson(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source, items }),
  });
}

interface FeedItemPayload {
  id: number;
  title: string;
  read: boolean;
}

interface FeedPayload {
  items: FeedItemPayload[];
}

interface ItemDetailPayload {
  item: FeedItemPayload;
}

interface ReadPayload {
  itemId: number;
  read: boolean;
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
}

async function markRead(server: TestServer, itemId: number): Promise<JsonResult<ReadPayload>> {
  return requestJson<ReadPayload>(`${server.baseUrl}/api/items/${itemId}/read`, { method: "POST" });
}

test("POST /api/items/:id/read 标已读且幂等，不存在的条目 404", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "x", [
    item({ title: "条目甲", url: "https://example.com/read-a" }),
    item({ title: "条目乙", url: "https://example.com/read-b" }),
  ]);
  assert.equal(pushed.status, 200);
  const [first, second] = pushed.body.results.map((entry) => entry.id!);
  assert.ok(first && second);

  const before = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.ok(before.body.items.every((entry) => entry.read === false), "新条目默认未读");

  const firstRead = await markRead(server, first);
  assert.equal(firstRead.status, 200);
  assert.deepEqual(firstRead.body, { itemId: first, read: true });

  // 重复标已读不报错，也不改变返回；首次阅读时间保留。
  const repeated = await markRead(server, first);
  assert.equal(repeated.status, 200);
  assert.deepEqual(repeated.body, { itemId: first, read: true });

  const feed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.deepEqual(
    feed.body.items.map((entry) => [entry.title, entry.read]),
    [
      ["条目乙", false],
      ["条目甲", true],
    ],
    "已读标记跟随条目返回，不改列表顺序",
  );

  assert.equal((await requestJson<ItemDetailPayload>(`${server.baseUrl}/api/items/${first}`)).body.item.read, true);
  assert.equal(
    (await requestJson<ItemDetailPayload>(`${server.baseUrl}/api/items/${second}`)).body.item.read,
    false,
    "读取详情接口本身不标已读，已读由详情页 loader 负责",
  );

  const missing = await requestJson<{ error: string; message: string }>(`${server.baseUrl}/api/items/999999/read`, {
    method: "POST",
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, "not_found");
  assert.equal(missing.body.message, "条目不存在");

  const malformed = await requestJson<{ error: string }>(`${server.baseUrl}/api/items/not-a-number/read`, {
    method: "POST",
  });
  assert.equal(malformed.status, 404);
  assert.equal(malformed.body.error, "not_found");
});

test("已读状态在情报、精选、落选和详情中返回，且不影响筛选与入选", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "x", [
    item({ title: "未读情报", url: "https://example.com/read-fresh-unread" }),
    item({ title: "已读情报", url: "https://example.com/read-fresh-read" }),
    item({ title: "已读精选", url: "https://example.com/read-liked" }),
    item({ title: "已读落选", url: "https://example.com/read-rejected" }),
  ]);
  assert.equal(pushed.status, 200);
  const ids = pushed.body.results.map((entry) => entry.id!);
  const [freshUnread, freshRead, liked, rejected] = ids;
  assert.ok(freshUnread && freshRead && liked && rejected);

  for (const id of [freshRead, liked, rejected]) {
    assert.equal((await markRead(server, id)).status, 200);
  }
  const up = await requestJson(`${server.baseUrl}/api/items/${liked}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verdict: "up" }),
  });
  assert.equal(up.status, 200);
  const down = await requestJson(`${server.baseUrl}/api/items/${rejected}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verdict: "down", reason: "不感兴趣" }),
  });
  assert.equal(down.status, 200);

  const fresh = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  const freshReads = new Map(fresh.body.items.map((entry) => [entry.id, entry.read]));
  assert.equal(freshReads.get(freshUnread), false);
  assert.equal(freshReads.get(freshRead), true);
  assert.ok(!freshReads.has(liked) && !freshReads.has(rejected), "已读不改变情报的入选范围");

  const likedFeed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.equal(likedFeed.body.items.find((entry) => entry.id === liked)?.read, true);

  const rejectedFeed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?view=rejected`);
  assert.equal(rejectedFeed.body.items.find((entry) => entry.id === rejected)?.read, true);
  assert.equal(rejectedFeed.body.items.find((entry) => entry.id === freshRead)?.read, undefined);
});
