import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { seedJudgment, seedScreening, setFirstSeenAt, startTestServer, type TestServer } from "./helpers.ts";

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
  url: string;
  source: string;
  author: string | null;
  publishedAt: string | null;
  firstSeenAt: string;
  title: string;
  recommendation: string | null;
  recommendable: boolean;
  engagement: Record<string, unknown> | null;
  tags: FeedTagPayload[];
  topicId: number | null;
  topicName: string | null;
  score: number | null;
  bookmarked: boolean;
  read: boolean;
}

interface FeedPayload {
  items: FeedItemPayload[];
  topics: { id: number; name: string; tags: { id: number; name: string }[] }[];
  nextCursor: string | null;
}

interface LikedFeedPayload {
  items: (FeedItemPayload & { feedback: { verdict: string; reason: string | null; createdAt: string } | null })[];
  nextCursor: string | null;
}

interface RejectedFeedPayload {
  items: (FeedItemPayload & { rejectionReason: string; rejectionDetail: string | null })[];
  nextCursor: string | null;
}

interface ItemDetailPayload {
  item: FeedItemPayload & {
    collectionMethod: string;
    searchTerm: string | null;
    collectionConditions: Record<string, unknown> | null;
    summary: string | null;
    content: string | null;
    transcript: string | null;
    feedback: { verdict: "up" | "down"; reason: string | null; createdAt: string } | null;
    rejectionReason: string | null;
    rejectionDetail: string | null;
    screening: { isAd: number } | null;
    judgment: unknown;
    modelRejected: boolean;
    threshold: unknown;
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
  assert.equal(newest.url, newestUrl);
  assert.equal(newest.author, "作者甲");
  assert.equal(newest.publishedAt, newestPublishedExpected);
  assert.ok(Number.isFinite(Date.parse(newest.firstSeenAt)), "列表接口返回 firstSeenAt");
  assert.equal(newest.recommendation, null);
  assert.equal(newest.recommendable, true);
  assert.equal(newest.read, false);
  assert.equal("summary" in newest, false, "列表不再返回简介");
  assert.equal("collectionMethod" in newest, false, "列表不再返回采集方式");
  assert.equal("searchTerm" in newest, false, "列表不再返回搜索词");
  assert.equal("collectionConditions" in newest, false, "列表不再返回采集条件");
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
  assert.equal(detail.body.item.collectionMethod, "keyword");
  assert.equal(detail.body.item.searchTerm, "搜索词");
  assert.deepEqual(detail.body.item.collectionConditions, { order: "like" });
  assert.equal(detail.body.item.summary, "简介");
  assert.equal(detail.body.item.transcript, "字幕内容");
  assert.equal(detail.body.item.content, "全文内容");
  assert.deepEqual(detail.body.item.engagement, { views: 100, likes: 9 });
  assert.deepEqual(detail.body.item.tags, [
    { id: tag, name: "标签", topicId: topic, topicName: "主题", keywordId: null },
  ]);
  assert.equal(detail.body.item.feedback, null);
  assert.equal(detail.body.item.rejectionReason, null);
  assert.equal(detail.body.item.rejectionDetail, null);
  assert.equal(detail.body.item.screening, null);
  assert.equal(detail.body.item.judgment, null);
  assert.equal(detail.body.item.modelRejected, false);
  assert.ok(detail.body.item.threshold);

  const missing = await requestJson<{ error: string }>(`${server.baseUrl}/api/items/999999`);
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error);

  const malformed = await requestJson<{ error: string }>(`${server.baseUrl}/api/items/not-a-number`);
  assert.equal(malformed.status, 404);
  assert.ok(malformed.body.error);
});

async function paginateFeed(
  server: TestServer,
  params: Record<string, string>,
  limit: number,
): Promise<{
  items: FeedItemPayload[];
  pages: number;
  firstNextCursor: string | null;
}> {
  const items: FeedItemPayload[] = [];
  let cursor: string | null = null;
  let pages = 0;
  let firstNextCursor: string | null = null;
  do {
    const query = new URLSearchParams({ ...params, limit: String(limit) });
    if (cursor !== null) query.set("cursor", cursor);
    const page = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?${query.toString()}`);
    assert.equal(page.status, 200, JSON.stringify(page.body));
    if (pages === 0) firstNextCursor = page.body.nextCursor;
    items.push(...page.body.items);
    cursor = page.body.nextCursor;
    pages += 1;
    assert.ok(pages < 100, "分页没有在合理页数内结束");
  } while (cursor !== null);
  return { items, pages, firstNextCursor };
}

test("/api/feed 的 limit 和 cursor 非法返回 400，边界值可用", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  for (const query of [
    "limit=0",
    "limit=101",
    "limit=-1",
    "limit=1.5",
    "limit=abc",
    "limit=",
    "cursor=",
    "cursor=not-a-cursor",
    "cursor=Zm9v",
  ]) {
    const response = await requestJson<{ error: string }>(`${server.baseUrl}/api/feed?${query}`);
    assert.equal(response.status, 400, query);
    assert.equal(response.body.error, "invalid_query");
  }

  const min = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?limit=1`);
  assert.equal(min.status, 200);
  assert.deepEqual(min.body.items, []);
  assert.equal(min.body.nextCursor, null);

  const max = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?limit=100`);
  assert.equal(max.status, 200);
  assert.equal(max.body.nextCursor, null);
});

test("/api/feed 游标分页跨页不重不漏，fresh 支持 topicId/tagId/q 且末页 nextCursor 为 null", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topic = await createTopic(server, "分页主题");
  const tag = await createTag(server, topic, "分页标签");
  const count = 17;
  const pushed = await push(
    server,
    "bilibili",
    Array.from({ length: count }, (_, index) =>
      item({
        title: index % 2 === 0 ? `分页 关键词 ${index}` : `分页 普通 ${index}`,
        publishedAt: daysAgoIso((index % 5) + 1),
        tagIds: [tag],
      }),
    ),
  );
  assert.equal(pushed.status, 200);
  const ids = pushed.body.results.map((entry) => entry.id!);
  // 每两个条目共享一个采集时刻，验证同刻靠 id 倒序时跨页也不重复。
  setFirstSeenAt(
    server,
    ids.map((id, index) => ({
      id,
      firstSeenAt: new Date(Date.UTC(2026, 11, 13, 16, 0, 0) + Math.floor(index / 2) * 3_600_000).toISOString(),
    })),
  );

  const full = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?limit=100`);
  assert.equal(full.status, 200);
  assert.equal(full.body.items.length, count);
  assert.equal(full.body.nextCursor, null);

  const paged = await paginateFeed(server, {}, 5);
  assert.ok(paged.pages > 1);
  assert.ok(paged.firstNextCursor);
  assert.deepEqual(paged.items.map((entry) => entry.id), full.body.items.map((entry) => entry.id));
  assert.equal(new Set(paged.items.map((entry) => entry.id)).size, count);

  const filter = { topicId: String(topic), tagId: String(tag), q: "关键词" };
  const filteredFull = await requestJson<FeedPayload>(
    `${server.baseUrl}/api/feed?${new URLSearchParams({ ...filter, limit: "100" })}`,
  );
  assert.equal(filteredFull.status, 200);
  assert.equal(filteredFull.body.items.length, 9);
  const filteredPaged = await paginateFeed(server, filter, 2);
  assert.ok(filteredPaged.pages > 1);
  assert.ok(filteredPaged.firstNextCursor);
  assert.deepEqual(
    filteredPaged.items.map((entry) => entry.id),
    filteredFull.body.items.map((entry) => entry.id),
  );
});

test("/api/feed liked 游标分页遵循精选排序；rejected 与 saved 共用列表游标", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const settings = await requestJson<Record<string, unknown>>(`${server.baseUrl}/api/admin/model-settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scoreWeight: 1, freshnessWeight: 0, pickMinScore: 50 }),
  });
  assert.equal(settings.status, 200);
  const topic = await createTopic(server, "精选分页主题");
  const tag = await createTag(server, topic, "精选分页标签");
  const count = 12;
  const pushed = await push(
    server,
    "bilibili",
    Array.from({ length: count }, (_, index) =>
      item({
        title: `精选 关键词 ${index}`,
        tagIds: [tag],
        publishedAt:
          index % 4 === 0 ? null : new Date(Date.UTC(2026, 11, 1 + (index % 3), 0, 0, 0)).toISOString(),
      }),
    ),
  );
  assert.equal(pushed.status, 200);
  const ids = pushed.body.results.map((entry) => entry.id!);
  for (const [index, id] of ids.entries()) {
    seedScreening(server, id, { topicId: topic });
    seedJudgment(server, id, topic, index % 3 === 0 ? { fit: 2, actionable: 1 } : { fit: 3, actionable: 3 });
  }
  setFirstSeenAt(
    server,
    ids.map((id, index) => ({
      id,
      firstSeenAt:
        index < 2
          ? "2026-12-13T15:30:00.000Z"
          : new Date(Date.UTC(2026, 11, 13, 16, 0, 0) + Math.floor((index - 2) / 2) * 3_600_000).toISOString(),
    })),
  );

  const likedFull = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?view=liked&limit=100`);
  assert.equal(likedFull.status, 200);
  assert.equal(likedFull.body.items.length, count);
  const likedPaged = await paginateFeed(server, { view: "liked" }, 4);
  assert.ok(likedPaged.pages > 1);
  assert.ok(likedPaged.firstNextCursor);
  assert.deepEqual(
    likedPaged.items.map((entry) => entry.id),
    likedFull.body.items.map((entry) => entry.id),
  );

  const filter = { view: "liked", topicId: String(topic), tagId: String(tag), q: "关键词" };
  const filteredFull = await requestJson<FeedPayload>(
    `${server.baseUrl}/api/feed?${new URLSearchParams({ ...filter, limit: "100" })}`,
  );
  const filteredPaged = await paginateFeed(server, filter, 3);
  assert.ok(filteredPaged.pages > 1);
  assert.deepEqual(
    filteredPaged.items.map((entry) => entry.id),
    filteredFull.body.items.map((entry) => entry.id),
  );

  // 精选游标不能拿给列表排序使用，解出来类型不匹配按非法游标处理。
  const wrongKind = await requestJson<{ error: string }>(
    `${server.baseUrl}/api/feed?view=fresh&cursor=${encodeURIComponent(likedPaged.firstNextCursor!)}`,
  );
  assert.equal(wrongKind.status, 400);

  const extra = await push(
    server,
    "x",
    Array.from({ length: 5 }, (_, index) => item({ title: `落选分页 ${index}` })),
  );
  assert.equal(extra.status, 200);
  const extraIds = extra.body.results.map((entry) => entry.id!);
  for (const id of extraIds) {
    const response = await fetch(`${server.baseUrl}/api/items/${id}/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verdict: "down" }),
    });
    assert.equal(response.status, 200);
  }
  const rejectedFull = await requestJson<FeedPayload>(
    `${server.baseUrl}/api/feed?view=rejected&reason=disliked&limit=100`,
  );
  assert.equal(rejectedFull.status, 200);
  assert.equal(rejectedFull.body.items.length, 5);
  const rejectedPaged = await paginateFeed(server, { view: "rejected", reason: "disliked" }, 2);
  assert.ok(rejectedPaged.pages > 1);
  assert.deepEqual(
    rejectedPaged.items.map((entry) => entry.id),
    rejectedFull.body.items.map((entry) => entry.id),
  );

  for (const id of extraIds) {
    const response = await fetch(`${server.baseUrl}/api/items/${id}/bookmark`, { method: "POST" });
    assert.equal(response.status, 200);
  }
  const savedFull = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?view=saved&limit=100`);
  assert.equal(savedFull.status, 200);
  assert.equal(savedFull.body.items.length, 5);
  const savedPaged = await paginateFeed(server, { view: "saved" }, 2);
  assert.ok(savedPaged.pages > 1);
  assert.deepEqual(
    savedPaged.items.map((entry) => entry.id),
    savedFull.body.items.map((entry) => entry.id),
  );
});

test("/api/feed 列表 DTO 裁剪字段：精选带 feedback、落选带原因，详情保持全量", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topic = await createTopic(server, "裁剪主题");
  const pushed = await push(
    server,
    "bilibili",
    ["情报", "精选", "落选"].map((label) =>
      item({
        title: `列表字段裁剪 ${label}`,
        summary: "列表不返回的简介",
        content: "详情正文",
        transcript: "详情字幕",
        searchTerm: "裁剪搜索词",
        collectionConditions: { order: "favorite", windowDays: 7 },
      }),
    ),
  );
  assert.equal(pushed.status, 200);
  const [freshId, likedId, rejectedId] = pushed.body.results.map((entry) => entry.id!);
  assert.ok(freshId && likedId && rejectedId);

  const up = await fetch(`${server.baseUrl}/api/items/${likedId}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ verdict: "up" }),
  });
  assert.equal(up.status, 200);
  seedScreening(server, rejectedId, { topicId: topic, isAd: 0.9 });
  seedJudgment(server, rejectedId, topic, { fit: 0, actionable: 0 });

  const cardKeys = [
    "author",
    "bookmarked",
    "engagement",
    "firstSeenAt",
    "id",
    "publishedAt",
    "read",
    "recommendable",
    "recommendation",
    "score",
    "source",
    "tags",
    "title",
    "topicId",
    "topicName",
    "url",
  ].sort();

  const fresh = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  const freshItem = fresh.body.items.find((entry) => entry.id === freshId);
  assert.ok(freshItem);
  assert.deepEqual(Object.keys(freshItem).sort(), cardKeys);

  const liked = await requestJson<LikedFeedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  const likedItem = liked.body.items.find((entry) => entry.id === likedId);
  assert.ok(likedItem);
  assert.deepEqual(Object.keys(likedItem).sort(), [...cardKeys, "feedback"].sort());
  assert.equal(likedItem.feedback?.verdict, "up");

  const rejected = await requestJson<RejectedFeedPayload>(
    `${server.baseUrl}/api/feed?view=rejected&reason=below_threshold`,
  );
  const rejectedItem = rejected.body.items.find((entry) => entry.id === rejectedId);
  assert.ok(rejectedItem);
  assert.deepEqual(
    Object.keys(rejectedItem).sort(),
    [...cardKeys, "rejectionDetail", "rejectionReason"].sort(),
  );
  assert.equal(rejectedItem.rejectionReason, "below_threshold");
  assert.ok(rejectedItem.rejectionDetail);
  for (const removed of ["summary", "screening", "judgment", "modelRejected", "collectionConditions", "searchTerm", "collectionMethod"]) {
    assert.equal(removed in rejectedItem, false, `列表不应返回 ${removed}`);
  }

  const detail = await requestJson<ItemDetailPayload>(`${server.baseUrl}/api/items/${rejectedId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.item.summary, "列表不返回的简介");
  assert.equal(detail.body.item.content, "详情正文");
  assert.equal(detail.body.item.transcript, "详情字幕");
  assert.equal(detail.body.item.searchTerm, "裁剪搜索词");
  assert.deepEqual(detail.body.item.collectionConditions, { order: "favorite", windowDays: 7 });
  assert.equal(typeof detail.body.item.collectionMethod, "string");
  assert.equal(detail.body.item.screening?.isAd, 0.9);
  assert.ok("judgment" in detail.body.item);
  assert.equal(detail.body.item.modelRejected, true);
  assert.ok("threshold" in detail.body.item);
});
