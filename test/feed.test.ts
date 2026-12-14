import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "feed-test-token";

interface JsonResult<T> {
  status: number;
  body: T;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<JsonResult<T>> {
  const response = await fetch(url, init);
  return { status: response.status, body: (await response.json()) as T };
}

async function push(server: TestServer, source: string, items: Record<string, unknown>[]): Promise<JsonResult<Record<string, unknown>>> {
  return requestJson(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source, items }),
  });
}

async function createTopic(server: TestServer, name: string): Promise<number> {
  const response = await requestJson<{ id: number }>(`${server.baseUrl}/api/admin/topics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  assert.equal(response.status, 201);
  return response.body.id;
}

async function createTag(server: TestServer, topicId: number, name: string): Promise<number> {
  const response = await requestJson<{ id: number }>(`${server.baseUrl}/api/admin/tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topicId, name }),
  });
  assert.equal(response.status, 201);
  return response.body.id;
}

async function createWechatSubscription(server: TestServer, topicId: number, accountName: string): Promise<number> {
  const response = await requestJson<{ id: number }>(`${server.baseUrl}/api/admin/wechat-subscriptions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topicId, accountName }),
  });
  assert.equal(response.status, 201);
  return response.body.id;
}

interface FeedTagPayload {
  id: number;
  name: string;
  topicId: number;
  topicName: string;
  keywordId: number | null;
}

interface FeedItemPayload {
  id: number;
  source: string;
  collectionMethod: string;
  searchTerm: string | null;
  collectionConditions: Record<string, unknown> | null;
  url: string;
  title: string;
  author: string | null;
  publishedAt: string | null;
  summary: string | null;
  engagement: Record<string, unknown> | null;
  tags: FeedTagPayload[];
  topicId: number | null;
  topicName: string | null;
  score: number | null;
}

interface FeedPayload {
  items: FeedItemPayload[];
  topics: { id: number; name: string; tags: { id: number; name: string }[] }[];
}

interface ItemDetailPayload {
  item: FeedItemPayload & {
    content: string | null;
    transcript: string | null;
    feedback: { verdict: "up" | "down"; reason: string | null; createdAt: string } | null;
  };
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
}

test("/api/feed 返回全部情报，按发布时间从新到旧，未知时间排最后", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "主题 A");
  const tagA1 = await createTag(server, topicA, "标签 A1");
  const tagA2 = await createTag(server, topicA, "标签 A2");
  const topicB = await createTopic(server, "主题 B");
  const tagB1 = await createTag(server, topicB, "标签 B1");

  const newestUrl = "https://example.com/newest";
  const pushed = await push(server, "bilibili", [
    item({ title: "最早", url: "https://example.com/oldest", publishedAt: "2026-01-01T00:00:00Z", tagIds: [tagA1] }),
    item({ title: "未知时间", url: "https://example.com/unknown", tagIds: [tagB1] }),
    item({
      title: "最新",
      url: newestUrl,
      author: "作者甲",
      publishedAt: "2026-01-03T08:30:00+08:00",
      summary: "最新简介",
      engagement: { views: 12000, likes: 340, favorites: 56, comments: 7 },
      searchTerm: "herdr",
      collectionConditions: { order: "favorite", windowDays: 7 },
      tagIds: [tagA1],
    }),
    item({ title: "同日先推", url: "https://example.com/same-1", publishedAt: "2026-01-02T00:00:00Z", tagIds: [tagA2] }),
    item({ title: "同日后推", url: "https://example.com/same-2", publishedAt: "2026-01-02T00:00:00Z", tagIds: [tagB1] }),
  ]);
  assert.equal(pushed.status, 200);
  assert.equal(pushed.body.inserted, 5);

  const feed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(feed.status, 200);
  assert.deepEqual(
    feed.body.items.map((entry) => entry.title),
    ["最新", "同日后推", "同日先推", "最早", "未知时间"],
  );

  const newest = feed.body.items[0]!;
  assert.equal(newest.source, "bilibili");
  assert.equal(newest.collectionMethod, "keyword");
  assert.equal(newest.searchTerm, "herdr");
  assert.deepEqual(newest.collectionConditions, { order: "favorite", windowDays: 7 });
  assert.equal(newest.url, newestUrl);
  assert.equal(newest.author, "作者甲");
  assert.equal(newest.publishedAt, "2026-01-03T00:30:00.000Z");
  assert.equal(newest.summary, "最新简介");
  assert.equal(newest.score, null, "还没有打分的条目 score 为 null");
  assert.deepEqual(newest.engagement, { views: 12000, likes: 340, favorites: 56, comments: 7 });
  assert.deepEqual(newest.tags, [
    { id: tagA1, name: "标签 A1", topicId: topicA, topicName: "主题 A", keywordId: null },
  ]);

  assert.equal(feed.body.items[4]!.publishedAt, null);
  assert.deepEqual(feed.body.items[4]!.tags, [
    { id: tagB1, name: "标签 B1", topicId: topicB, topicName: "主题 B", keywordId: null },
  ]);

  // 筛选栏和页面共用这份主题、标签清单。
  assert.deepEqual(feed.body.topics, [
    { id: topicA, name: "主题 A", tags: [{ id: tagA1, name: "标签 A1" }, { id: tagA2, name: "标签 A2" }] },
    { id: topicB, name: "主题 B", tags: [{ id: tagB1, name: "标签 B1" }] },
  ]);
});

test("/api/feed 按主题、标签及两者交集筛选，且不重复条目", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "主题 A");
  const tagA1 = await createTag(server, topicA, "标签 A1");
  const tagA2 = await createTag(server, topicA, "标签 A2");
  const topicB = await createTopic(server, "主题 B");
  const tagB1 = await createTag(server, topicB, "标签 B1");

  const pushed = await push(server, "x", [
    item({ title: "A1", url: "https://example.com/a1", publishedAt: "2026-02-01T00:00:00Z", tagIds: [tagA1] }),
    item({ title: "A2", url: "https://example.com/a2", publishedAt: "2026-02-02T00:00:00Z", tagIds: [tagA2] }),
    item({ title: "B1", url: "https://example.com/b1", publishedAt: "2026-02-03T00:00:00Z", tagIds: [tagB1] }),
    item({ title: "跨主题", url: "https://example.com/both", publishedAt: "2026-02-04T00:00:00Z", tagIds: [tagA1, tagB1] }),
    item({ title: "无标签", url: "https://example.com/no-tag", publishedAt: "2026-02-05T00:00:00Z" }),
  ]);
  assert.equal(pushed.status, 200);

  const byTopic = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?topicId=${topicA}`);
  assert.equal(byTopic.status, 200);
  assert.deepEqual(byTopic.body.items.map((entry) => entry.title), ["跨主题", "A2", "A1"]);

  const byTag = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?tagId=${tagA1}`);
  assert.equal(byTag.status, 200);
  assert.deepEqual(byTag.body.items.map((entry) => entry.title), ["跨主题", "A1"]);

  // 没有初筛时归到标签里最小的主题：跨主题条目只算主题 A，主题 B 下不再出现。
  const otherTopic = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?topicId=${topicB}&tagId=${tagA1}`);
  assert.equal(otherTopic.status, 200);
  assert.deepEqual(otherTopic.body.items, []);

  // 标签筛选仍按 item_tags 判断；归属主题和标签不必属于同一主题。
  const tagAcrossTopic = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?topicId=${topicA}&tagId=${tagB1}`);
  assert.equal(tagAcrossTopic.status, 200);
  assert.deepEqual(tagAcrossTopic.body.items.map((entry) => entry.title), ["跨主题"]);
  assert.equal(tagAcrossTopic.body.items[0]!.tags.length, 2);
  assert.equal(tagAcrossTopic.body.items[0]!.topicId, topicA);
  assert.equal(tagAcrossTopic.body.items[0]!.topicName, "主题 A");
});

test("/api/feed 的主题筛选按公众号订阅归属公众号文章", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const subscribedTopic = await createTopic(server, "公众号主题");
  const otherTopic = await createTopic(server, "别的主题");
  await createWechatSubscription(server, subscribedTopic, "数字生命卡兹克");

  const pushed = await push(server, "wechat", [
    item({
      title: "已订阅公众号文章",
      url: "https://mp.weixin.qq.com/s/subscribed",
      author: "数字生命卡兹克",
      collectionMethod: "account",
      publishedAt: "2026-04-01T00:00:00Z",
    }),
    item({
      title: "未订阅公众号文章",
      url: "https://mp.weixin.qq.com/s/unsubscribed",
      author: "别的公众号",
      collectionMethod: "account",
      publishedAt: "2026-04-02T00:00:00Z",
    }),
  ]);
  assert.equal(pushed.status, 200);
  const otherSource = await push(server, "bilibili", [
    item({
      title: "同作者的其他信源",
      url: "https://example.com/bili-same-author",
      author: "数字生命卡兹克",
      publishedAt: "2026-04-03T00:00:00Z",
    }),
  ]);
  assert.equal(otherSource.status, 200);

  // 不带主题筛选时三条都在；主题筛选只按订阅关系带出公众号文章。
  const all = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(all.body.items.length, 3);

  const filtered = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?topicId=${subscribedTopic}`);
  assert.equal(filtered.status, 200);
  assert.deepEqual(
    filtered.body.items.map((entry) => entry.title),
    ["已订阅公众号文章"],
  );

  const emptyTopic = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?topicId=${otherTopic}`);
  assert.equal(emptyTopic.status, 200);
  assert.deepEqual(emptyTopic.body.items, []);
});

test("/api/items/:id 返回详情，未知编号返回 404", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topic = await createTopic(server, "主题");
  const tag = await createTag(server, topic, "标签");

  const pushed = await push(server, "bilibili", [
    item({
      title: "详情标题",
      url: "https://example.com/detail",
      author: "作者",
      publishedAt: "2026-03-01T12:00:00Z",
      summary: "简介",
      content: "全文内容",
      transcript: "字幕内容",
      engagement: { views: 100, likes: 9 },
      searchTerm: "搜索词",
      collectionConditions: { order: "like" },
      tagIds: [tag],
    }),
  ]);
  assert.equal(pushed.status, 200);

  const feed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  const id = feed.body.items[0]!.id;

  const detail = await requestJson<ItemDetailPayload>(`${server.baseUrl}/api/items/${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.item.title, "详情标题");
  assert.equal(detail.body.item.url, "https://example.com/detail");
  assert.equal(detail.body.item.transcript, "字幕内容");
  assert.equal(detail.body.item.content, "全文内容");
  assert.deepEqual(detail.body.item.engagement, { views: 100, likes: 9 });
  assert.deepEqual(detail.body.item.tags, [
    { id: tag, name: "标签", topicId: topic, topicName: "主题", keywordId: null },
  ]);
  assert.equal(detail.body.item.feedback, null);

  const missing = await requestJson<{ error: string }>(`${server.baseUrl}/api/items/999999`);
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error);

  const malformed = await requestJson<{ error: string }>(`${server.baseUrl}/api/items/not-a-number`);
  assert.equal(malformed.status, 404);
  assert.ok(malformed.body.error);
});
