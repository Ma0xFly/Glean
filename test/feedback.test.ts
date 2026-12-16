import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "feedback-test-token";
const MAX_REASON_LENGTH = 1000;
const DAY_MS = 86_400_000;

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

interface JsonResult<T> {
  status: number;
  body: T;
}

interface IngestResult {
  id: number | null;
  url: string | null;
  outcome: "inserted" | "updated" | "unchanged" | "invalid";
}

interface IngestResponse {
  received: number;
  inserted: number;
  updated: number;
  unchanged: number;
  invalid: number;
  results: IngestResult[];
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<JsonResult<T>> {
  const response = await fetch(url, init);
  return { status: response.status, body: (await response.json()) as T };
}

async function push(server: TestServer, source: string, items: Record<string, unknown>[]): Promise<JsonResult<IngestResponse>> {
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
  url: string;
  title: string;
  author: string | null;
  publishedAt: string | null;
  summary: string | null;
  engagement: Record<string, unknown> | null;
  bookmarked: boolean;
  tags: FeedTagPayload[];
}

interface FeedPayload {
  items: FeedItemPayload[];
  topics: { id: number; name: string; tags: { id: number; name: string }[] }[];
  nextCursor: string | null;
}

type Split = "development" | "holdout";

interface FeedbackPayload {
  feedback: {
    verdict: "up" | "down";
    reason: string | null;
    createdAt: string;
    updatedAt: string;
    split: Split;
  };
}

interface BookmarkPayload {
  itemId: number;
  bookmarked: boolean;
}

interface LikedPayload {
  items: (FeedItemPayload & {
    feedback: { verdict: "up"; reason: string | null; createdAt: string };
  })[];
  topics: unknown[];
}

interface ItemDetailPayload {
  item: FeedItemPayload & {
    content: string | null;
    transcript: string | null;
    feedback: { verdict: "up" | "down"; reason: string | null; createdAt: string } | null;
    rejectionReason: string | null;
  };
}

interface RuleResponse {
  rule: { id: number };
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
}

async function itemByTitle(server: TestServer, title: string): Promise<FeedItemPayload> {
  const feed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(feed.status, 200);
  const found = feed.body.items.find((entry) => entry.title === title);
  assert.ok(found, `情报里应该有「${title}」`);
  return found;
}

async function itemDetail(server: TestServer, itemId: number): Promise<ItemDetailPayload["item"]> {
  const detail = await requestJson<ItemDetailPayload>(`${server.baseUrl}/api/items/${itemId}`);
  assert.equal(detail.status, 200);
  return detail.body.item;
}

async function feedback(
  server: TestServer,
  itemId: number,
  body: unknown,
): Promise<JsonResult<FeedbackPayload>> {
  return requestJson<FeedbackPayload>(`${server.baseUrl}/api/items/${itemId}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function bookmark(server: TestServer, itemId: number): Promise<JsonResult<BookmarkPayload>> {
  // 票面约定 body 可为空，这里就不带 Content-Type 和 body。
  return requestJson<BookmarkPayload>(`${server.baseUrl}/api/items/${itemId}/bookmark`, { method: "POST" });
}

async function createBlockRule(server: TestServer, pattern: string): Promise<number> {
  const response = await requestJson<RuleResponse>(`${server.baseUrl}/api/admin/rules`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "block", matchType: "keyword", pattern }),
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.rule.id;
}

async function setRuleEnabled(server: TestServer, ruleId: number, enabled: boolean): Promise<void> {
  const response = await requestJson<RuleResponse>(`${server.baseUrl}/api/admin/rules/block/${ruleId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

test("👍 后条目离开情报、进入精选，详情能读到反馈", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "bilibili", [
    item({ title: "精选的条目", url: "https://example.com/up", author: "作者", publishedAt: daysAgoIso(2) }),
  ]);
  assert.equal(pushed.status, 200);
  const itemId = (await itemByTitle(server, "精选的条目")).id;

  const response = await feedback(server, itemId, { verdict: "up" });
  assert.equal(response.status, 200);
  assert.equal(response.body.feedback.verdict, "up");
  assert.equal(response.body.feedback.reason, null);
  assert.ok(response.body.feedback.createdAt);
  assert.ok(response.body.feedback.updatedAt);
  assert.ok(response.body.feedback.split === "development" || response.body.feedback.split === "holdout");

  const fresh = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(fresh.status, 200);
  assert.deepEqual(fresh.body.items, []);

  const liked = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.equal(liked.status, 200);
  assert.equal(liked.body.items.length, 1);
  const likedItem = liked.body.items[0]!;
  assert.equal(likedItem.id, itemId);
  assert.equal(likedItem.title, "精选的条目");
  assert.equal(likedItem.url, "https://example.com/up");
  assert.equal(likedItem.author, "作者");
  assert.deepEqual(likedItem.feedback, {
    verdict: "up",
    reason: null,
    createdAt: response.body.feedback.createdAt,
  });

  const detail = await itemDetail(server, itemId);
  assert.equal(detail.feedback?.verdict, "up");
  assert.equal(detail.feedback?.reason, null);
  assert.equal(detail.rejectionReason, null);
});

test("👎 带原因后条目离开情报，记为点过 👎；重新 👍 时清掉这个原因", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "x", [
    item({ title: "带原因", url: "https://example.com/down-reason", publishedAt: daysAgoIso(1) }),
    item({ title: "不带原因", url: "https://example.com/down-no-reason", publishedAt: daysAgoIso(2) }),
  ]);
  assert.equal(pushed.status, 200);

  const withReason = await itemByTitle(server, "带原因");
  const withoutReason = await itemByTitle(server, "不带原因");

  const downWithReason = await feedback(server, withReason.id, { verdict: "down", reason: "  太营销了  " });
  assert.equal(downWithReason.status, 200);
  assert.equal(downWithReason.body.feedback.verdict, "down");
  assert.equal(downWithReason.body.feedback.reason, "太营销了");

  const downWithoutReason = await feedback(server, withoutReason.id, { verdict: "down" });
  assert.equal(downWithoutReason.status, 200);
  assert.equal(downWithoutReason.body.feedback.reason, null);

  assert.equal((await itemDetail(server, withReason.id)).rejectionReason, "disliked");
  assert.equal((await itemDetail(server, withoutReason.id)).rejectionReason, "disliked");

  const fresh = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.deepEqual(fresh.body.items, []);
  const liked = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(liked.body.items, []);

  const detail = await itemDetail(server, withReason.id);
  assert.equal(detail.feedback?.verdict, "down");
  assert.equal(detail.feedback?.reason, "太营销了");

  const upAgain = await feedback(server, withReason.id, { verdict: "up" });
  assert.equal(upAgain.status, 200);
  assert.equal((await itemDetail(server, withReason.id)).rejectionReason, null);

  const likedAfterUp = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(
    likedAfterUp.body.items.map((entry) => entry.title),
    ["带原因"],
  );
});

test("同一条反馈只划分一次，更新反馈不改变开发集/留出集归属", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await push(server, "wechat", [item({ title: "反复反馈", url: "https://example.com/again" })]);
  const itemId = (await itemByTitle(server, "反复反馈")).id;

  const first = await feedback(server, itemId, { verdict: "up" });
  assert.equal(first.status, 200);

  const second = await feedback(server, itemId, { verdict: "down", reason: "再想想" });
  assert.equal(second.status, 200);
  assert.equal(second.body.feedback.verdict, "down");
  assert.equal(second.body.feedback.reason, "再想想");
  assert.equal(second.body.feedback.split, first.body.feedback.split);
  assert.equal(second.body.feedback.createdAt, first.body.feedback.createdAt);

  const third = await feedback(server, itemId, { verdict: "up", reason: "还是有用" });
  assert.equal(third.status, 200);
  assert.equal(third.body.feedback.split, first.body.feedback.split);
  assert.equal(third.body.feedback.createdAt, first.body.feedback.createdAt);

  const detail = await itemDetail(server, itemId);
  assert.equal(detail.feedback?.verdict, "up");
  assert.equal(detail.feedback?.reason, "还是有用");
});

test("反馈原因的空白、长度和非法输入", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await push(server, "manual", [item({ title: "校验", url: "https://example.com/validate" })]);
  const itemId = (await itemByTitle(server, "校验")).id;

  const blank = await feedback(server, itemId, { verdict: "up", reason: "   " });
  assert.equal(blank.status, 200);
  assert.equal(blank.body.feedback.reason, null);

  const trimmed = await feedback(server, itemId, { verdict: "up", reason: "  一句原因  " });
  assert.equal(trimmed.status, 200);
  assert.equal(trimmed.body.feedback.reason, "一句原因");

  const longest = await feedback(server, itemId, { verdict: "up", reason: "a".repeat(MAX_REASON_LENGTH) });
  assert.equal(longest.status, 200);
  assert.equal(longest.body.feedback.reason, "a".repeat(MAX_REASON_LENGTH));

  const tooLong = await feedback(server, itemId, { verdict: "up", reason: "a".repeat(MAX_REASON_LENGTH + 1) });
  assert.equal(tooLong.status, 400);

  // 超长原因即使两边有空白，去空白后仍按长度拒绝。
  const paddedTooLong = await feedback(server, itemId, {
    verdict: "up",
    reason: `  ${"a".repeat(MAX_REASON_LENGTH + 1)}  `,
  });
  assert.equal(paddedTooLong.status, 400);

  const badVerdict = await feedback(server, itemId, { verdict: "sideways" });
  assert.equal(badVerdict.status, 400);

  const missingVerdict = await feedback(server, itemId, {});
  assert.equal(missingVerdict.status, 400);

  const badReasonType = await feedback(server, itemId, { verdict: "up", reason: 42 });
  assert.equal(badReasonType.status, 400);

  const badJson = await requestJson<{ error: string }>(`${server.baseUrl}/api/items/${itemId}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not json",
  });
  assert.equal(badJson.status, 400);

  const missingItem = await feedback(server, 999_999, { verdict: "up" });
  assert.equal(missingItem.status, 404);

  const badItemId = await feedback(server, Number.NaN, { verdict: "up" });
  assert.equal(badItemId.status, 404);
});

test("精选里的 👍 条目同一采集日内按发布时间倒序、未知时间最后，并沿用主题和标签筛选", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "主题 A");
  const tagA1 = await createTag(server, topicA, "标签 A1");
  const tagA2 = await createTag(server, topicA, "标签 A2");
  const topicB = await createTopic(server, "主题 B");
  const tagB1 = await createTag(server, topicB, "标签 B1");

  const pushed = await push(server, "bilibili", [
    item({ title: "较新", url: "https://example.com/liked-new", publishedAt: daysAgoIso(1), tagIds: [tagA1] }),
    item({ title: "较旧", url: "https://example.com/liked-old", publishedAt: daysAgoIso(3), tagIds: [tagA2] }),
    item({ title: "未知时间", url: "https://example.com/liked-unknown", tagIds: [tagB1] }),
    item({ title: "没有反馈", url: "https://example.com/untouched", publishedAt: daysAgoIso(2), tagIds: [tagB1] }),
    item({ title: "点过没用", url: "https://example.com/liked-down", publishedAt: daysAgoIso(4), tagIds: [tagA1] }),
  ]);
  assert.equal(pushed.status, 200);

  const newer = await itemByTitle(server, "较新");
  const older = await itemByTitle(server, "较旧");
  const unknown = await itemByTitle(server, "未知时间");
  const down = await itemByTitle(server, "点过没用");

  for (const target of [newer, older, unknown]) {
    const response = await feedback(server, target.id, { verdict: "up", reason: "喜欢" });
    assert.equal(response.status, 200);
  }
  const downResponse = await feedback(server, down.id, { verdict: "down" });
  assert.equal(downResponse.status, 200);

  const liked = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.equal(liked.status, 200);
  assert.deepEqual(
    liked.body.items.map((entry) => entry.title),
    ["较新", "较旧", "未知时间"],
  );

  const byTopic = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked&topicId=${topicA}`);
  assert.deepEqual(
    byTopic.body.items.map((entry) => entry.title),
    ["较新", "较旧"],
  );

  const byTag = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked&tagId=${tagA2}`);
  assert.deepEqual(
    byTag.body.items.map((entry) => entry.title),
    ["较旧"],
  );

  const crossFilter = await requestJson<LikedPayload>(
    `${server.baseUrl}/api/feed?view=liked&topicId=${topicA}&tagId=${tagB1}`,
  );
  assert.deepEqual(crossFilter.body.items, []);

  const fresh = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?view=fresh`);
  assert.deepEqual(
    fresh.body.items.map((entry) => entry.title),
    ["没有反馈"],
  );

  const badView = await requestJson<{ error: string }>(`${server.baseUrl}/api/feed?view=best`);
  assert.equal(badView.status, 400);
  assert.ok(badView.body.error);
});

test("已淘汰的条目即使点过 👍 也不出现在精选，停用规则后按反馈恢复", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await push(server, "bilibili", [
    item({ title: "先点赞再被屏蔽", url: "https://example.com/liked-then-blocked", publishedAt: daysAgoIso(1) }),
  ]);
  const itemId = (await itemByTitle(server, "先点赞再被屏蔽")).id;

  const response = await feedback(server, itemId, { verdict: "up" });
  assert.equal(response.status, 200);

  const before = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(
    before.body.items.map((entry) => entry.title),
    ["先点赞再被屏蔽"],
  );

  // 通过规则接口造屏蔽，让条目离开情报和精选。
  const ruleId = await createBlockRule(server, "先点赞再被屏蔽");
  assert.equal((await itemDetail(server, itemId)).rejectionReason, "blocked");
  const blocked = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(blocked.body.items, []);

  // 规则停用后重判把原因清回 NULL，点过的 👍 仍在，条目回到精选。
  await setRuleEnabled(server, ruleId, false);
  assert.equal((await itemDetail(server, itemId)).rejectionReason, null);
  const restored = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(
    restored.body.items.map((entry) => entry.title),
    ["先点赞再被屏蔽"],
  );
});

test("屏蔽命中的条目点 👍 或 👎 都不会进入情报和精选，停用规则后按反馈恢复", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "bilibili", [
    item({ title: "屏蔽后点赞", url: "https://example.com/blocked-up" }),
    item({ title: "屏蔽后点踩", url: "https://example.com/blocked-down" }),
  ]);
  assert.equal(pushed.status, 200);
  const upId = (await itemByTitle(server, "屏蔽后点赞")).id;
  const downId = (await itemByTitle(server, "屏蔽后点踩")).id;

  const ruleId = await createBlockRule(server, "屏蔽后");
  assert.equal((await itemDetail(server, upId)).rejectionReason, "blocked");
  assert.equal((await itemDetail(server, downId)).rejectionReason, "blocked");

  assert.equal((await feedback(server, upId, { verdict: "up" })).status, 200);
  assert.equal((await feedback(server, downId, { verdict: "down", reason: "不想看" })).status, 200);

  // 反馈不能覆盖屏蔽结论：两边都不回信息流。
  assert.equal((await itemDetail(server, upId)).rejectionReason, "blocked");
  assert.equal((await itemDetail(server, downId)).rejectionReason, "blocked");
  assert.deepEqual((await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`)).body.items, []);
  assert.deepEqual((await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`)).body.items, []);

  // 停用规则后，👍 的条目回到精选，👎 的条目保持 disliked。
  await setRuleEnabled(server, ruleId, false);
  const restoredLiked = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(
    restoredLiked.body.items.map((entry) => entry.title),
    ["屏蔽后点赞"],
  );
  assert.equal((await itemDetail(server, upId)).rejectionReason, null);
  assert.equal((await itemDetail(server, downId)).rejectionReason, "disliked");
});

test("先点 👎 再收到内容变化，反馈和 disliked 都保留", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const url = "https://example.com/down-then-updated";
  const first = await push(server, "bilibili", [item({ title: "旧标题", url })]);
  assert.equal(first.status, 200);
  const itemId = first.body.results[0]!.id;
  assert.equal(typeof itemId, "number");

  const down = await feedback(server, itemId!, { verdict: "down", reason: "别再推" });
  assert.equal(down.status, 200);
  assert.equal((await itemDetail(server, itemId!)).rejectionReason, "disliked");

  const updated = await push(server, "bilibili", [item({ title: "新标题", url })]);
  assert.equal(updated.status, 200);
  assert.equal(updated.body.updated, 1);
  assert.equal(updated.body.results[0]!.id, itemId);

  const detail = await itemDetail(server, itemId!);
  assert.equal(detail.title, "新标题");
  assert.equal(detail.feedback?.verdict, "down");
  assert.equal(detail.feedback?.reason, "别再推");
  assert.equal(detail.rejectionReason, "disliked");
  assert.deepEqual((await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`)).body.items, []);
  assert.deepEqual((await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`)).body.items, []);
});

test("留出集满 100 条后，新的反馈都归开发集", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const items = Array.from({ length: 300 }, (_, index) =>
    item({ title: `样本 ${index + 1}`, url: `https://example.com/split-${index + 1}`, publishedAt: daysAgoIso(1) }),
  );
  const pushed = await push(server, "x", items);
  assert.equal(pushed.status, 200);
  assert.equal(pushed.body.inserted, 300);

  const feedItems: FeedItemPayload[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor !== null) query.set("cursor", cursor);
    const page = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?${query}`);
    assert.equal(page.status, 200);
    feedItems.push(...page.body.items);
    cursor = page.body.nextCursor;
  } while (cursor !== null);
  assert.equal(feedItems.length, 300);

  const splits: Split[] = [];
  for (const entry of feedItems) {
    const response = await feedback(server, entry.id, { verdict: "up" });
    assert.equal(response.status, 200);
    splits.push(response.body.feedback.split);
  }

  const holdoutCount = splits.filter((split) => split === "holdout").length;
  const developmentCount = splits.filter((split) => split === "development").length;
  assert.equal(holdoutCount, 100);
  assert.equal(developmentCount, 200);

  // 留出集满之后不允许再抽中留出集：找到第 100 个 holdout，它之后的样本必须全部是 development。
  const lastHoldoutIndex = splits.lastIndexOf("holdout");
  assert.ok(lastHoldoutIndex >= 0);
  assert.ok(splits.slice(lastHoldoutIndex + 1).every((split) => split === "development"));

  const extra = await push(server, "x", [
    item({ title: "第 301 条", url: "https://example.com/split-extra", publishedAt: daysAgoIso(1) }),
  ]);
  assert.equal(extra.status, 200);
  const extraId = (await itemByTitle(server, "第 301 条")).id;
  const extraFeedback = await feedback(server, extraId, { verdict: "up" });
  assert.equal(extraFeedback.status, 200);
  assert.equal(extraFeedback.body.feedback.split, "development");
});

test("收藏接口切换 bookmarked，列表和详情同步，不存在的条目 404", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "bilibili", [
    item({ title: "收藏条目", url: "https://example.com/bookmark" }),
    item({ title: "未收藏条目", url: "https://example.com/no-bookmark" }),
  ]);
  assert.equal(pushed.status, 200);
  const saved = await itemByTitle(server, "收藏条目");
  const untouched = await itemByTitle(server, "未收藏条目");
  assert.equal(saved.bookmarked, false);
  assert.equal(untouched.bookmarked, false);
  assert.equal((await itemDetail(server, saved.id)).bookmarked, false);

  const on = await bookmark(server, saved.id);
  assert.equal(on.status, 200);
  assert.deepEqual(on.body, { itemId: saved.id, bookmarked: true });

  const feed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(feed.body.items.find((entry) => entry.id === saved.id)?.bookmarked, true);
  assert.equal(feed.body.items.find((entry) => entry.id === untouched.id)?.bookmarked, false);
  assert.equal((await itemDetail(server, saved.id)).bookmarked, true);

  const off = await bookmark(server, saved.id);
  assert.equal(off.status, 200);
  assert.deepEqual(off.body, { itemId: saved.id, bookmarked: false });
  assert.equal((await itemDetail(server, saved.id)).bookmarked, false);
  assert.equal(
    (await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`)).body.items.find((entry) => entry.id === saved.id)?.bookmarked,
    false,
  );

  const missing = await requestJson<{ error: string }>(`${server.baseUrl}/api/items/999999/bookmark`, { method: "POST" });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, "not_found");
  const malformed = await requestJson<{ error: string }>(`${server.baseUrl}/api/items/not-a-number/bookmark`, {
    method: "POST",
  });
  assert.equal(malformed.status, 404);
});

test("收藏不影响入选；条目被 👎 淘汰后收藏仍在，精选和落选列表都返回 bookmarked", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "x", [
    item({ title: "收藏后淘汰", url: "https://example.com/bookmark-down", publishedAt: daysAgoIso(1) }),
  ]);
  assert.equal(pushed.status, 200);
  const target = await itemByTitle(server, "收藏后淘汰");

  assert.equal((await bookmark(server, target.id)).body.bookmarked, true);
  // 收藏不改入选：条目仍在情报里。
  assert.ok(
    (await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`)).body.items.some((entry) => entry.id === target.id),
  );

  await feedback(server, target.id, { verdict: "down", reason: "不想看" });
  const detail = await itemDetail(server, target.id);
  assert.equal(detail.rejectionReason, "disliked");
  assert.equal(detail.bookmarked, true);
  assert.equal(detail.feedback?.verdict, "down");
  assert.ok(
    !(await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`)).body.items.some((entry) => entry.id === target.id),
  );

  const rejected = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?view=rejected`);
  const rejectedItem = rejected.body.items.find((entry) => entry.id === target.id);
  assert.equal(rejectedItem?.bookmarked, true);

  await feedback(server, target.id, { verdict: "up" });
  const liked = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  const likedItem = liked.body.items.find((entry) => entry.id === target.id);
  assert.equal(likedItem?.bookmarked, true);
});
