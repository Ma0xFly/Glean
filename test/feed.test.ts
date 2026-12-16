import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setFirstSeenAt, startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "feed-test-token";
const DAY_MS = 86_400_000;

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

interface JsonResult<T> {
  status: number;
  body: T;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<JsonResult<T>> {
  const response = await fetch(url, init);
  return { status: response.status, body: (await response.json()) as T };
}

interface IngestBody {
  inserted: number;
  results: { id: number | null }[];
}

async function push(server: TestServer, source: string, items: Record<string, unknown>[]): Promise<JsonResult<IngestBody>> {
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
  firstSeenAt: string;
  summary: string | null;
  engagement: Record<string, unknown> | null;
  bookmarked: boolean;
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

test("/api/feed 返回全部情报，同一采集日内按采集时间从新到旧，同批按 id 倒序", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "主题 A");
  const tagA1 = await createTag(server, topicA, "标签 A1");
  const tagA2 = await createTag(server, topicA, "标签 A2");
  const topicB = await createTopic(server, "主题 B");
  const tagB1 = await createTag(server, topicB, "标签 B1");

  const newestInstant = new Date(Date.now() - 3 * DAY_MS);
  const newestBeijing = new Date(newestInstant.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19);
  const newestPublishedInput = `${newestBeijing}+08:00`;
  const newestPublishedExpected = new Date(newestPublishedInput).toISOString();
  const sameDayPublished = daysAgoIso(4);
  const newestUrl = "https://example.com/newest";
  const pushed = await push(server, "bilibili", [
    item({ title: "最早", url: "https://example.com/oldest", publishedAt: daysAgoIso(5), tagIds: [tagA1] }),
    item({ title: "未知时间", url: "https://example.com/unknown", tagIds: [tagB1] }),
    item({
      title: "最新",
      url: newestUrl,
      author: "作者甲",
      publishedAt: newestPublishedInput,
      summary: "最新简介",
      engagement: { views: 12000, likes: 340, favorites: 56, comments: 7 },
      searchTerm: "herdr",
      collectionConditions: { order: "favorite", windowDays: 7 },
      tagIds: [tagA1],
    }),
    item({ title: "同日先推", url: "https://example.com/same-1", publishedAt: sameDayPublished, tagIds: [tagA2] }),
    item({ title: "同日后推", url: "https://example.com/same-2", publishedAt: sameDayPublished, tagIds: [tagB1] }),
  ]);
  assert.equal(pushed.status, 200);
  assert.equal(pushed.body.inserted, 5);

  const feed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(feed.status, 200);
  assert.deepEqual(
    feed.body.items.map((entry) => entry.title),
    ["同日后推", "同日先推", "最新", "未知时间", "最早"],
  );

  const newest = feed.body.items.find((entry) => entry.title === "最新");
  assert.ok(newest);
  assert.equal(newest.source, "bilibili");
  assert.equal(newest.collectionMethod, "keyword");
  assert.equal(newest.searchTerm, "herdr");
  assert.deepEqual(newest.collectionConditions, { order: "favorite", windowDays: 7 });
  assert.equal(newest.url, newestUrl);
  assert.equal(newest.author, "作者甲");
  assert.equal(newest.publishedAt, newestPublishedExpected);
  assert.ok(Number.isFinite(Date.parse(newest.firstSeenAt)), "列表接口返回 firstSeenAt");
  assert.equal(newest.summary, "最新简介");
  assert.equal(newest.score, null, "还没有打分的条目 score 为 null");
  assert.equal(newest.bookmarked, false, "新条目默认未收藏");
  assert.deepEqual(newest.engagement, { views: 12000, likes: 340, favorites: 56, comments: 7 });
  assert.deepEqual(newest.tags, [
    { id: tagA1, name: "标签 A1", topicId: topicA, topicName: "主题 A", keywordId: null },
  ]);

  const unknown = feed.body.items.find((entry) => entry.title === "未知时间");
  assert.ok(unknown);
  assert.equal(unknown.publishedAt, null);
  assert.deepEqual(unknown.tags, [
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
    item({ title: "A1", url: "https://example.com/a1", publishedAt: daysAgoIso(5), tagIds: [tagA1] }),
    item({ title: "A2", url: "https://example.com/a2", publishedAt: daysAgoIso(4), tagIds: [tagA2] }),
    item({ title: "B1", url: "https://example.com/b1", publishedAt: daysAgoIso(3), tagIds: [tagB1] }),
    item({ title: "跨主题", url: "https://example.com/both", publishedAt: daysAgoIso(2), tagIds: [tagA1, tagB1] }),
    item({ title: "无标签", url: "https://example.com/no-tag", publishedAt: daysAgoIso(1) }),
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
      publishedAt: daysAgoIso(3),
    }),
    item({
      title: "未订阅公众号文章",
      url: "https://mp.weixin.qq.com/s/unsubscribed",
      author: "别的公众号",
      collectionMethod: "account",
      publishedAt: daysAgoIso(2),
    }),
  ]);
  assert.equal(pushed.status, 200);
  const otherSource = await push(server, "bilibili", [
    item({
      title: "同作者的其他信源",
      url: "https://example.com/bili-same-author",
      author: "数字生命卡兹克",
      publishedAt: daysAgoIso(1),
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

test("/api/feed 按北京采集日期倒序分组，组内按采集时间倒序、同一时刻按 id 倒序，并返回 firstSeenAt", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "bilibili", [
    item({ title: "前一日采集", publishedAt: "2026-12-20T00:00:00Z" }),
    item({ title: "当日早批新发布", publishedAt: "2026-12-14T00:00:00Z" }),
    item({ title: "当日早批未知发布" }),
    item({ title: "当日同时先推", publishedAt: "2026-12-01T00:00:00Z" }),
    item({ title: "当日同时后推", publishedAt: "2026-12-02T00:00:00Z" }),
    item({ title: "当日晚批旧发布", publishedAt: "2026-12-10T00:00:00Z" }),
  ]);
  assert.equal(pushed.status, 200);
  const ids = pushed.body.results.map((entry) => entry.id!);
  const seenAt = [
    "2026-12-13T15:30:00.000Z", // 北京 12-13 23:30
    "2026-12-14T01:00:00.000Z", // 以下均为北京 12-14
    "2026-12-14T01:30:00.000Z",
    "2026-12-14T02:30:00.000Z",
    "2026-12-14T02:30:00.000Z", // 同一时刻靠 id 倒序
    "2026-12-14T04:00:00.000Z",
  ];
  setFirstSeenAt(
    server,
    ids.map((id, index) => ({ id, firstSeenAt: seenAt[index]! })),
  );

  const feed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(feed.status, 200);
  // 同一天里后一批排在前面；晚批的发布时间故意更旧，确认排序只看采集时间。
  assert.deepEqual(
    feed.body.items.map((entry) => entry.title),
    [
      "当日晚批旧发布",
      "当日同时后推",
      "当日同时先推",
      "当日早批未知发布",
      "当日早批新发布",
      "前一日采集",
    ],
  );
  assert.equal(feed.body.items[0]!.firstSeenAt, "2026-12-14T04:00:00.000Z");
  assert.equal(
    feed.body.items.find((entry) => entry.title === "当日早批未知发布")?.firstSeenAt,
    "2026-12-14T01:30:00.000Z",
  );
});

test("/api/feed?view=rejected 也按北京采集日期倒序分组，组内按采集时间倒序", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "bilibili", [
    item({ title: "前一日落选", publishedAt: "2026-12-20T00:00:00Z" }),
    item({ title: "当日落选", publishedAt: "2026-12-14T00:00:00Z" }),
    item({ title: "当日晚批落选", publishedAt: "2026-12-01T00:00:00Z" }),
  ]);
  assert.equal(pushed.status, 200);
  const ids = pushed.body.results.map((entry) => entry.id!);
  const rule = await requestJson<{ rule: { id: number } }>(`${server.baseUrl}/api/admin/rules`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "block", matchType: "keyword", pattern: "落选" }),
  });
  assert.equal(rule.status, 201);
  setFirstSeenAt(server, [
    { id: ids[0]!, firstSeenAt: "2026-12-13T15:30:00.000Z" },
    { id: ids[1]!, firstSeenAt: "2026-12-13T16:30:00.000Z" }, // 北京 12-14 00:30
    { id: ids[2]!, firstSeenAt: "2026-12-14T04:00:00.000Z" }, // 北京 12-14 12:00
  ]);

  const rejected = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?view=rejected`);
  assert.equal(rejected.status, 200);
  assert.deepEqual(
    rejected.body.items.map((entry) => entry.title),
    ["当日晚批落选", "当日落选", "前一日落选"],
  );
});

test("/api/feed 的 q 搜标题和简介、英文大小写不敏感，%/_ 按字面匹配，并与主题、标签取交集", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "搜索主题 A");
  const tagA = await createTag(server, topicA, "搜索标签 A");
  const topicB = await createTopic(server, "搜索主题 B");
  const tagB = await createTag(server, topicB, "搜索标签 B");

  const pushed = await push(server, "x", [
    item({ title: "Agent 入门", summary: "讲工具使用", tagIds: [tagA], publishedAt: daysAgoIso(4) }),
    item({ title: "闲聊", summary: "关于 aGeNt 的讨论", tagIds: [tagA], publishedAt: daysAgoIso(3) }),
    item({ title: "百分号 %_ 特殊", tagIds: [tagB], publishedAt: daysAgoIso(2) }),
    item({ title: "无关条目", summary: "没有关键词", tagIds: [tagB], publishedAt: daysAgoIso(1) }),
  ]);
  assert.equal(pushed.status, 200);

  const search = (params: Record<string, string>): Promise<JsonResult<FeedPayload>> =>
    requestJson(`${server.baseUrl}/api/feed?${new URLSearchParams(params)}`);
  const titles = (result: JsonResult<FeedPayload>): string[] => result.body.items.map((entry) => entry.title);

  // 标题命中 + 简介命中；同一批里后推的在前，所以「闲聊」排在「Agent 入门」前。
  assert.deepEqual(titles(await search({ q: "agent" })), ["闲聊", "Agent 入门"]);
  assert.deepEqual(titles(await search({ q: "AGENT" })), ["闲聊", "Agent 入门"], "英文大小写不敏感");
  assert.deepEqual(titles(await search({ q: "工具使用" })), ["Agent 入门"], "简介也参与匹配");

  // % 和 _ 不转义会匹配所有条目；只该命中标题里带这两个字符的那一条。
  assert.deepEqual(titles(await search({ q: "%" })), ["百分号 %_ 特殊"]);
  assert.deepEqual(titles(await search({ q: "_" })), ["百分号 %_ 特殊"]);

  const all = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.deepEqual(titles(await search({ q: "  agent  " })), ["闲聊", "Agent 入门"], "首尾空白不影响匹配");
  assert.deepEqual(titles(await search({ q: "   " })), titles(all), "纯空白等于不筛");
  assert.deepEqual(titles(await search({ q: "" })), titles(all), "空 q 等于不筛");

  // 搜索和主题/标签是交集，不互相覆盖。
  assert.deepEqual(titles(await search({ q: "agent", topicId: String(topicA) })), ["闲聊", "Agent 入门"]);
  assert.deepEqual(titles(await search({ q: "agent", tagId: String(tagA) })), ["闲聊", "Agent 入门"]);
  assert.deepEqual(titles(await search({ q: "agent", topicId: String(topicB) })), []);
  assert.deepEqual(titles(await search({ q: "工具使用", tagId: String(tagB) })), []);
  assert.deepEqual(
    titles(await search({ q: "agent", topicId: String(topicA), tagId: String(tagA) })),
    ["闲聊", "Agent 入门"],
  );
});

test("/api/feed 的 liked 和 rejected 也受 q 约束，落选还能和 reason、source 组合", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const likedPush = await push(server, "bilibili", [
    item({ title: "共同词 点赞", url: "https://example.com/up-match" }),
    item({ title: "别的 点赞", url: "https://example.com/up-other" }),
  ]);
  assert.equal(likedPush.status, 200);
  const rejectedPush = await push(server, "x", [
    item({ title: "共同词 点踩", url: "https://example.com/down-match" }),
    item({ title: "别的 点踩", url: "https://example.com/down-other" }),
  ]);
  assert.equal(rejectedPush.status, 200);
  const upMatch = likedPush.body.results[0]!.id!;
  const upOther = likedPush.body.results[1]!.id!;
  const downMatch = rejectedPush.body.results[0]!.id!;
  const downOther = rejectedPush.body.results[1]!.id!;
  assert.ok(upMatch && upOther && downMatch && downOther);

  const feedback = async (id: number, verdict: "up" | "down"): Promise<void> => {
    const response = await fetch(`${server.baseUrl}/api/items/${id}/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verdict }),
    });
    assert.equal(response.status, 200);
  };
  await feedback(upMatch, "up");
  await feedback(upOther, "up");
  await feedback(downMatch, "down");
  await feedback(downOther, "down");

  const view = (params: Record<string, string>): Promise<JsonResult<FeedPayload>> =>
    requestJson(`${server.baseUrl}/api/feed?${new URLSearchParams(params)}`);
  const titles = (result: JsonResult<FeedPayload>): string[] => result.body.items.map((entry) => entry.title);

  assert.deepEqual(titles(await view({ view: "liked", q: "共同词" })), ["共同词 点赞"]);
  assert.deepEqual(titles(await view({ view: "rejected", q: "共同词" })), ["共同词 点踩"]);
  assert.deepEqual(
    titles(await view({ view: "rejected", q: "共同词", reason: "disliked", source: "x" })),
    ["共同词 点踩"],
    "搜索和落选的原因、信源取交集",
  );
  assert.deepEqual(titles(await view({ view: "rejected", q: "共同词", reason: "disliked", source: "bilibili" })), []);
  assert.deepEqual(titles(await view({ view: "rejected", q: "共同词", reason: "blocked" })), []);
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
      publishedAt: daysAgoIso(2),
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
  assert.ok(Number.isFinite(Date.parse(detail.body.item.firstSeenAt)), "详情接口返回 firstSeenAt");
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
