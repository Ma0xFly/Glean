import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "feedback-test-token";
const MAX_REASON_LENGTH = 1000;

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

interface FeedTagPayload {
  id: number;
  name: string;
  topicId: number;
  topicName: string;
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
  tags: FeedTagPayload[];
}

interface FeedPayload {
  items: FeedItemPayload[];
  topics: { id: number; name: string; tags: { id: number; name: string }[] }[];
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
  };
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
}

async function itemByTitle(server: TestServer, title: string): Promise<FeedItemPayload> {
  const feed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(feed.status, 200);
  const found = feed.body.items.find((entry) => entry.title === title);
  assert.ok(found, `新料里应该有「${title}」`);
  return found;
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

/** 落选原因目前没有读取接口，直接读同一份库文件核对持久化结果。 */
function readRejectionReason(dbPath: string, itemId: number): string | null {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare("SELECT rejection_reason FROM items WHERE id = ?").get(itemId) as
      | { rejection_reason: string | null }
      | undefined;
    return row?.rejection_reason ?? null;
  } finally {
    db.close();
  }
}

/** 模拟屏蔽规则模块重判后写入的淘汰原因；规则模块还没有读取接口。 */
function setRejectionReason(dbPath: string, itemId: number, reason: string | null): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("UPDATE items SET rejection_reason = ? WHERE id = ?").run(reason, itemId);
  } finally {
    db.close();
  }
}

test("👍 后条目离开新料、进入值得读，详情能读到反馈", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "bilibili", [
    item({ title: "值得读的条目", url: "https://example.com/up", author: "作者", publishedAt: "2026-03-02T00:00:00Z" }),
  ]);
  assert.equal(pushed.status, 200);
  const itemId = (await itemByTitle(server, "值得读的条目")).id;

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
  assert.equal(likedItem.title, "值得读的条目");
  assert.equal(likedItem.url, "https://example.com/up");
  assert.equal(likedItem.author, "作者");
  assert.deepEqual(likedItem.feedback, {
    verdict: "up",
    reason: null,
    createdAt: response.body.feedback.createdAt,
  });

  const detail = await requestJson<ItemDetailPayload>(`${server.baseUrl}/api/items/${itemId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.item.feedback?.verdict, "up");
  assert.equal(detail.body.item.feedback?.reason, null);
});

test("👎 带原因后条目离开新料，记为点过 👎；重新 👍 时清掉这个原因", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "x", [
    item({ title: "带原因", url: "https://example.com/down-reason", publishedAt: "2026-04-01T00:00:00Z" }),
    item({ title: "不带原因", url: "https://example.com/down-no-reason", publishedAt: "2026-04-02T00:00:00Z" }),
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

  assert.equal(readRejectionReason(server.dbPath, withReason.id), "disliked");
  assert.equal(readRejectionReason(server.dbPath, withoutReason.id), "disliked");

  const fresh = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.deepEqual(fresh.body.items, []);
  const liked = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(liked.body.items, []);

  const detail = await requestJson<ItemDetailPayload>(`${server.baseUrl}/api/items/${withReason.id}`);
  assert.equal(detail.body.item.feedback?.verdict, "down");
  assert.equal(detail.body.item.feedback?.reason, "太营销了");

  const upAgain = await feedback(server, withReason.id, { verdict: "up" });
  assert.equal(upAgain.status, 200);
  assert.equal(readRejectionReason(server.dbPath, withReason.id), null);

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

  const detail = await requestJson<ItemDetailPayload>(`${server.baseUrl}/api/items/${itemId}`);
  assert.equal(detail.body.item.feedback?.verdict, "up");
  assert.equal(detail.body.item.feedback?.reason, "还是有用");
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

test("值得读按发布时间倒序、未知时间最后，并沿用主题和标签筛选", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "主题 A");
  const tagA1 = await createTag(server, topicA, "标签 A1");
  const tagA2 = await createTag(server, topicA, "标签 A2");
  const topicB = await createTopic(server, "主题 B");
  const tagB1 = await createTag(server, topicB, "标签 B1");

  const pushed = await push(server, "bilibili", [
    item({ title: "较新", url: "https://example.com/liked-new", publishedAt: "2026-05-03T00:00:00Z", tagIds: [tagA1] }),
    item({ title: "较旧", url: "https://example.com/liked-old", publishedAt: "2026-05-01T00:00:00Z", tagIds: [tagA2] }),
    item({ title: "未知时间", url: "https://example.com/liked-unknown", tagIds: [tagB1] }),
    item({ title: "没有反馈", url: "https://example.com/untouched", publishedAt: "2026-05-04T00:00:00Z", tagIds: [tagB1] }),
    item({ title: "点过没用", url: "https://example.com/liked-down", publishedAt: "2026-05-05T00:00:00Z", tagIds: [tagA1] }),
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

test("已淘汰的条目即使点过 👍 也不出现在值得读", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await push(server, "bilibili", [
    item({ title: "先点赞再被屏蔽", url: "https://example.com/liked-then-blocked", publishedAt: "2026-07-01T00:00:00Z" }),
  ]);
  const itemId = (await itemByTitle(server, "先点赞再被屏蔽")).id;

  const response = await feedback(server, itemId, { verdict: "up" });
  assert.equal(response.status, 200);

  const before = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(
    before.body.items.map((entry) => entry.title),
    ["先点赞再被屏蔽"],
  );

  // 屏蔽重判后条目应同时离开新料和值得读；这里直接写库模拟规则模块的结果。
  setRejectionReason(server.dbPath, itemId, "blocked");
  const blocked = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(blocked.body.items, []);

  // 规则停用后重判把原因清回 NULL，点过的 👍 仍在，条目回到值得读。
  setRejectionReason(server.dbPath, itemId, null);
  const restored = await requestJson<LikedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.deepEqual(
    restored.body.items.map((entry) => entry.title),
    ["先点赞再被屏蔽"],
  );
});

test("留出集满 100 条后，新的反馈都归开发集", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const items = Array.from({ length: 300 }, (_, index) =>
    item({ title: `样本 ${index + 1}`, url: `https://example.com/split-${index + 1}`, publishedAt: "2026-06-01T00:00:00Z" }),
  );
  const pushed = await push(server, "x", items);
  assert.equal(pushed.status, 200);
  assert.equal(pushed.body.inserted, 300);

  const feed = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(feed.body.items.length, 300);

  const splits: Split[] = [];
  for (const entry of feed.body.items) {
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
    item({ title: "第 301 条", url: "https://example.com/split-extra", publishedAt: "2026-06-02T00:00:00Z" }),
  ]);
  assert.equal(extra.status, 200);
  const extraId = (await itemByTitle(server, "第 301 条")).id;
  const extraFeedback = await feedback(server, extraId, { verdict: "up" });
  assert.equal(extraFeedback.status, 200);
  assert.equal(extraFeedback.body.feedback.split, "development");
});
