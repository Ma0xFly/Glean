import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ensureRulesConsistent } from "../src/server/rules.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "screening-test-token";
const DAY_MS = 24 * 60 * 60 * 1000;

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

interface RejectedItemPayload {
  id: number;
  source: string;
  title: string;
  publishedAt: string | null;
  engagement: Record<string, unknown> | null;
  rejectionReason: string;
  tags: { id: number; name: string }[];
}

interface FeedPayload {
  items: RejectedItemPayload[];
  topics: { id: number; name: string; tags: { id: number; name: string }[] }[];
}

interface ItemDetailPayload {
  item: {
    id: number;
    title: string;
    rejectionReason: string | null;
    feedback: { verdict: "up" | "down"; reason: string | null } | null;
  };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<JsonResult<T>> {
  const response = await fetch(url, init);
  return { status: response.status, body: (await response.json()) as T };
}

async function push(
  server: TestServer,
  source: string,
  items: Record<string, unknown>[],
): Promise<IngestResponse> {
  const response = await requestJson<IngestResponse>(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source, items }),
  });
  assert.equal(response.status, 200);
  return response.body;
}

function pushedId(body: IngestResponse, index: number): number {
  const id = body.results[index]?.id;
  assert.equal(typeof id, "number");
  return id!;
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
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

async function saveLimit(
  server: TestServer,
  tagId: number,
  source: string,
  minValue: number | null,
  maxValue: number | null,
): Promise<{ id: number }> {
  const response = await requestJson<{ id: number }>(`${server.baseUrl}/api/admin/engagement-limits`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tagId, source, minValue, maxValue }),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function deleteLimit(server: TestServer, id: number): Promise<void> {
  const response = await requestJson(`${server.baseUrl}/api/admin/engagement-limits/${id}`, { method: "DELETE" });
  assert.equal(response.status, 200);
}

async function updateSettings(server: TestServer, body: Record<string, unknown>): Promise<void> {
  const response = await requestJson(`${server.baseUrl}/api/admin/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

async function createRule(server: TestServer, body: Record<string, unknown>): Promise<{ id: number }> {
  const response = await requestJson<{ rule: { id: number } }>(`${server.baseUrl}/api/admin/rules`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.rule;
}

async function deleteRule(server: TestServer, kind: string, id: number): Promise<number> {
  const response = await requestJson<{ affected: number }>(`${server.baseUrl}/api/admin/rules/${kind}/${id}`, {
    method: "DELETE",
  });
  assert.equal(response.status, 200);
  return response.body.affected;
}

async function feedback(
  server: TestServer,
  itemId: number,
  verdict: "up" | "down",
  reason: string | null = null,
): Promise<void> {
  const response = await requestJson(`${server.baseUrl}/api/items/${itemId}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(reason === null ? { verdict } : { verdict, reason }),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

async function itemDetail(server: TestServer, itemId: number): Promise<ItemDetailPayload["item"]> {
  const response = await requestJson<ItemDetailPayload>(`${server.baseUrl}/api/items/${itemId}`);
  assert.equal(response.status, 200);
  return response.body.item;
}

async function rejectedFeed(server: TestServer, query = ""): Promise<RejectedItemPayload[]> {
  const response = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?view=rejected${query}`);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.items;
}

async function freshTitles(server: TestServer): Promise<string[]> {
  const response = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(response.status, 200);
  return response.body.items.map((entry) => entry.title);
}

async function likedTitles(server: TestServer): Promise<string[]> {
  const response = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed?view=liked`);
  assert.equal(response.status, 200);
  return response.body.items.map((entry) => entry.title);
}

/** 唯一保留的直连库：制造旧版本才会留下的「有反馈却写着 out_of_range」的历史状态。 */
function withDb<T>(dbPath: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(dbPath);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

test("上下限之内放行，低于下限和高于上限记为超出范围", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  await saveLimit(server, tagId, "bilibili", 100, 1000);

  const pushed = await push(server, "bilibili", [
    item({ title: "下限上", engagement: { favorite: 100 }, tagIds: [tagId] }),
    item({ title: "上限上", engagement: { favorite: 1000 }, tagIds: [tagId] }),
    item({ title: "低于下限", engagement: { favorite: 99 }, tagIds: [tagId] }),
    item({ title: "高于上限", engagement: { favorite: 1001 }, tagIds: [tagId] }),
  ]);
  assert.equal(pushed.inserted, 4);

  const below = await itemDetail(server, pushedId(pushed, 2));
  assert.equal(below.rejectionReason, "out_of_range");
  const above = await itemDetail(server, pushedId(pushed, 3));
  assert.equal(above.rejectionReason, "out_of_range");
  assert.equal((await itemDetail(server, pushedId(pushed, 0))).rejectionReason, null);
  assert.equal((await itemDetail(server, pushedId(pushed, 1))).rejectionReason, null);

  assert.deepEqual(await freshTitles(server), ["上限上", "下限上"]);
  const rejected = await rejectedFeed(server);
  assert.equal(rejected.length, 2);
  assert.ok(rejected.every((entry) => entry.rejectionReason === "out_of_range"));
});

test("B站 取收藏数、X 取点赞数；没有可用互动数据一律放行", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  await saveLimit(server, tagId, "bilibili", 10, null);
  await saveLimit(server, tagId, "x", 10, null);
  await saveLimit(server, tagId, "manual", 10, null);

  const bilibili = await push(server, "bilibili", [
    // 点赞很高但收藏只有 5：B站 只看收藏。
    item({ title: "B站低收藏", engagement: { favorite: 5, like: 9999 }, tagIds: [tagId] }),
    item({ title: "B站高收藏", engagement: { favorite: 100, like: 0 }, tagIds: [tagId] }),
    item({ title: "B站没有互动数据", tagIds: [tagId] }),
    item({ title: "B站缺收藏字段", engagement: { views: 100000, like: 9999 }, tagIds: [tagId] }),
    item({ title: "B站收藏不是数字", engagement: { favorite: "5" }, tagIds: [tagId] }),
  ]);
  const x = await push(server, "x", [
    // 收藏列再高也不影响 X：只看点赞。
    item({ title: "X低点赞", engagement: { favorite: 9999, like: 5 }, tagIds: [tagId] }),
    item({ title: "X高点赞", engagement: { favorite: 0, like: 100 }, tagIds: [tagId] }),
  ]);
  const manual = await push(server, "manual", [
    item({ title: "手动添加没有互动量", collectionMethod: "manual", engagement: { like: 0 }, tagIds: [tagId] }),
  ]);

  assert.equal((await itemDetail(server, pushedId(bilibili, 0))).rejectionReason, "out_of_range");
  assert.equal((await itemDetail(server, pushedId(x, 0))).rejectionReason, "out_of_range");
  for (const [body, index] of [
    [bilibili, 1],
    [bilibili, 2],
    [bilibili, 3],
    [bilibili, 4],
    [x, 1],
    [manual, 0],
  ] as const) {
    assert.equal((await itemDetail(server, pushedId(body, index))).rejectionReason, null);
  }
  assert.deepEqual(await freshTitles(server), [
    "手动添加没有互动量",
    "X高点赞",
    "B站收藏不是数字",
    "B站缺收藏字段",
    "B站没有互动数据",
    "B站高收藏",
  ]);
});

test("标签没有上下限、条目没有标签时放行；多标签取任一标签放行", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const limitedTag = await createTag(server, topicId, "有上下限");
  const freeTag = await createTag(server, topicId, "没上下限");
  await saveLimit(server, limitedTag, "bilibili", 100, null);

  const pushed = await push(server, "bilibili", [
    item({ title: "没上下限的标签", engagement: { favorite: 1 }, tagIds: [freeTag] }),
    item({ title: "没有标签", engagement: { favorite: 1 } }),
    item({ title: "两个标签", engagement: { favorite: 50 }, tagIds: [limitedTag, freeTag] }),
  ]);
  for (const index of [0, 1, 2]) {
    assert.equal((await itemDetail(server, pushedId(pushed, index))).rejectionReason, null);
  }

  // 两个标签都设下限后，50 被两个标签同时排除才落选。
  await saveLimit(server, freeTag, "bilibili", 100, null);
  assert.equal((await itemDetail(server, pushedId(pushed, 2))).rejectionReason, "out_of_range");

  // 任一个标签放行就通过：另一个标签的下限只到 10。
  await saveLimit(server, freeTag, "bilibili", 10, null);
  assert.equal((await itemDetail(server, pushedId(pushed, 2))).rejectionReason, null);
  assert.deepEqual(await freshTitles(server), ["两个标签", "没有标签"]);
});

test("新增、修改、删除上下限后已有条目立即重判", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  const pushed = await push(server, "bilibili", [
    item({ title: "条目", engagement: { favorite: 500 }, tagIds: [tagId] }),
  ]);
  const id = pushedId(pushed, 0);
  assert.equal((await itemDetail(server, id)).rejectionReason, null);

  await saveLimit(server, tagId, "bilibili", 1000, null);
  assert.equal((await itemDetail(server, id)).rejectionReason, "out_of_range");
  assert.deepEqual(await freshTitles(server), []);
  assert.deepEqual(
    (await rejectedFeed(server)).map((entry) => entry.title),
    ["条目"],
  );

  // 改成范围内的上下限，落选原因要立刻清掉。
  await saveLimit(server, tagId, "bilibili", 100, 1000);
  assert.equal((await itemDetail(server, id)).rejectionReason, null);
  assert.deepEqual(await freshTitles(server), ["条目"]);
  assert.deepEqual(await rejectedFeed(server), []);

  // 上限收紧后再次落选；删掉整行上下限后恢复放行。
  const tightened = await saveLimit(server, tagId, "bilibili", 100, 100);
  assert.equal((await itemDetail(server, id)).rejectionReason, "out_of_range");
  await deleteLimit(server, tightened.id);
  assert.equal((await itemDetail(server, id)).rejectionReason, null);
  assert.deepEqual(await freshTitles(server), ["条目"]);
  assert.deepEqual(await rejectedFeed(server), []);
});

test("屏蔽优先于超出范围，解除屏蔽后恢复超出范围而不是空", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  await saveLimit(server, tagId, "bilibili", 1000, null);

  const pushed = await push(server, "bilibili", [
    item({ title: "广告 超过范围", engagement: { favorite: 500 }, tagIds: [tagId] }),
  ]);
  const id = pushedId(pushed, 0);
  assert.equal((await itemDetail(server, id)).rejectionReason, "out_of_range");

  const rule = await createRule(server, { kind: "block", matchType: "keyword", pattern: "广告" });
  assert.equal((await itemDetail(server, id)).rejectionReason, "blocked");
  assert.deepEqual(
    (await rejectedFeed(server, "&reason=blocked")).map((entry) => entry.title),
    ["广告 超过范围"],
  );
  assert.deepEqual(await rejectedFeed(server, "&reason=out_of_range"), []);

  const affected = await deleteRule(server, "block", rule.id);
  // 屏蔽解除时先置空，再被数字筛选补回 out_of_range；不能停在 null。
  assert.equal((await itemDetail(server, id)).rejectionReason, "out_of_range");
  // 一条条目从 blocked 变成 out_of_range 只算一次状态变化。
  assert.equal(affected, 1);
  assert.deepEqual(await freshTitles(server), []);
});

test("反馈决定位置：👍 救回后上下限和无关规则重判都不再打落，屏蔽仍优先", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "主题 A");
  const tagA = await createTag(server, topicA, "标签 A");
  const topicB = await createTopic(server, "主题 B");
  await createTag(server, topicB, "标签 B");
  const limit = await saveLimit(server, tagA, "bilibili", 1000, null);
  const pushed = await push(server, "bilibili", [
    item({
      title: "被误伤的条目",
      publishedAt: daysAgoIso(2),
      engagement: { favorite: 500 },
      tagIds: [tagA],
    }),
    item({
      title: "点过踩的条目",
      publishedAt: daysAgoIso(1),
      engagement: { favorite: 500 },
      tagIds: [tagA],
    }),
  ]);
  const rescuedId = pushedId(pushed, 0);
  const dislikedId = pushedId(pushed, 1);
  assert.equal((await itemDetail(server, rescuedId)).rejectionReason, "out_of_range");
  assert.equal((await itemDetail(server, dislikedId)).rejectionReason, "out_of_range");

  // 👎 可以把 out_of_range 换成 disliked。
  await feedback(server, dislikedId, "down", "不感兴趣");
  assert.equal((await itemDetail(server, dislikedId)).rejectionReason, "disliked");

  // 👍 直接清掉 out_of_range；数字筛选不在反馈时重跑，救援立即生效。
  await feedback(server, rescuedId, "up", "其实有用");
  assert.equal((await itemDetail(server, rescuedId)).rejectionReason, null);
  assert.deepEqual(await likedTitles(server), ["被误伤的条目"]);

  // 改同一个标签的上下限、条目仍然超出范围：救回的位置不再被数字筛选取代。
  await saveLimit(server, tagA, "bilibili", 2000, null);
  assert.equal((await itemDetail(server, rescuedId)).rejectionReason, null);
  assert.equal((await itemDetail(server, dislikedId)).rejectionReason, "disliked");
  assert.deepEqual(await likedTitles(server), ["被误伤的条目"]);
  assert.deepEqual(
    (await rejectedFeed(server, "&reason=disliked")).map((entry) => entry.title),
    ["点过踩的条目"],
  );

  // 给主题 B 加一条内容无关的屏蔽词也会触发全库重判；跨主题的改动同样不能把救回打落。
  const unrelated = await createRule(server, {
    kind: "block",
    matchType: "keyword",
    pattern: "主题 B 里才会出现的词",
  });
  assert.equal((await itemDetail(server, rescuedId)).rejectionReason, null);
  assert.deepEqual(await likedTitles(server), ["被误伤的条目"]);
  await deleteRule(server, "block", unrelated.id);
  assert.equal((await itemDetail(server, rescuedId)).rejectionReason, null);

  // 屏蔽仍然优先：命中后落选，原因 blocked；删掉规则后按反馈回到精选。
  const hit = await createRule(server, { kind: "block", matchType: "keyword", pattern: "被误伤" });
  assert.equal((await itemDetail(server, rescuedId)).rejectionReason, "blocked");
  assert.deepEqual(
    (await rejectedFeed(server, "&reason=blocked")).map((entry) => entry.title),
    ["被误伤的条目"],
  );
  assert.deepEqual(await likedTitles(server), []);

  await deleteRule(server, "block", hit.id);
  assert.equal((await itemDetail(server, rescuedId)).rejectionReason, null);
  assert.deepEqual(await likedTitles(server), ["被误伤的条目"]);

  // 👎 的条目也能被 👍 救回；之后重判不会因为仍然超出范围把它改回 out_of_range。
  await feedback(server, dislikedId, "up", "再看一眼");
  assert.equal((await itemDetail(server, dislikedId)).rejectionReason, null);
  assert.deepEqual(await likedTitles(server), ["点过踩的条目", "被误伤的条目"]);

  await saveLimit(server, tagA, "bilibili", 3000, null);
  assert.equal((await itemDetail(server, rescuedId)).rejectionReason, null);
  assert.equal((await itemDetail(server, dislikedId)).rejectionReason, null);
  assert.deepEqual(await likedTitles(server), ["点过踩的条目", "被误伤的条目"]);

  // 删除上下限后仍留在精选（反馈都是 👍）。
  await deleteLimit(server, limit.id);
  assert.equal((await itemDetail(server, rescuedId)).rejectionReason, null);
  assert.equal((await itemDetail(server, dislikedId)).rejectionReason, null);
  assert.deepEqual(await likedTitles(server), ["点过踩的条目", "被误伤的条目"]);
});

test("重判纠正历史状态：有 👍 的 out_of_range 变回空原因，有 👎 的变成 disliked", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  await saveLimit(server, tagId, "bilibili", 1000, null);
  const pushed = await push(server, "bilibili", [
    item({
      title: "后来点了赞",
      publishedAt: daysAgoIso(1),
      engagement: { favorite: 500 },
      tagIds: [tagId],
    }),
    item({
      title: "后来点了踩",
      publishedAt: daysAgoIso(2),
      engagement: { favorite: 500 },
      tagIds: [tagId],
    }),
  ]);
  const upId = pushedId(pushed, 0);
  const downId = pushedId(pushed, 1);
  await feedback(server, upId, "up");
  await feedback(server, downId, "down");

  // 模拟旧版本留下的错误状态：反馈已经存在，原因却被重判写回 out_of_range。
  withDb(server.dbPath, (db) => {
    db.prepare("UPDATE items SET rejection_reason = 'out_of_range' WHERE id IN (?, ?)").run(upId, downId);
  });
  assert.equal((await itemDetail(server, upId)).rejectionReason, "out_of_range");
  assert.equal((await itemDetail(server, downId)).rejectionReason, "out_of_range");

  // 改上下限触发全库重判；条目仍然超出范围，位置必须按反馈纠正。
  await saveLimit(server, tagId, "bilibili", 2000, null);
  assert.equal((await itemDetail(server, upId)).rejectionReason, null);
  assert.equal((await itemDetail(server, downId)).rejectionReason, "disliked");
  assert.deepEqual(await likedTitles(server), ["后来点了赞"]);
  assert.deepEqual(
    (await rejectedFeed(server, "&reason=disliked")).map((entry) => entry.title),
    ["后来点了踩"],
  );
});

test("内容变了的条目重新入库时，有反馈的位置仍由反馈决定", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const tagId = await createTag(server, topicId, "标签");
  await saveLimit(server, tagId, "bilibili", 1000, null);
  const url = `https://example.com/${randomUUID()}`;
  const first = await push(server, "bilibili", [
    item({ title: "会被救回的条目", url, engagement: { favorite: 500 }, tagIds: [tagId] }),
  ]);
  const itemId = pushedId(first, 0);
  assert.equal((await itemDetail(server, itemId)).rejectionReason, "out_of_range");

  await feedback(server, itemId, "up");
  assert.equal((await itemDetail(server, itemId)).rejectionReason, null);

  // 内容变了才算 updated；入库重判仍会跑数字筛选，但反馈决定位置，不能再写回 out_of_range。
  const updated = await push(server, "bilibili", [
    item({ title: "改过标题的条目", url, engagement: { favorite: 500 }, tagIds: [tagId] }),
  ]);
  assert.equal(updated.updated, 1);
  assert.equal((await itemDetail(server, itemId)).title, "改过标题的条目");
  assert.equal((await itemDetail(server, itemId)).rejectionReason, null);
  assert.deepEqual(await likedTitles(server), ["改过标题的条目"]);
});

test("下限为空不做数字筛选、上限也不生效；多标签里有一个下限为空就放行", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const upperOnly = await createTag(server, topicId, "只有上限");
  const bothBounds = await createTag(server, topicId, "有上下限");
  await saveLimit(server, upperOnly, "bilibili", null, 100);
  await saveLimit(server, bothBounds, "bilibili", 100, 1000);

  const pushed = await push(server, "bilibili", [
    // 收藏 500 高于上限 100，但下限为空时这个标签整个不筛选，情报里能看到。
    item({
      title: "下限为空",
      publishedAt: daysAgoIso(1),
      engagement: { favorite: 500 },
      tagIds: [upperOnly],
    }),
    // 多标签里只要有一个标签下限为空，整条不做数字筛选，另一个标签的上下限也不生效。
    item({
      title: "多标签含下限为空",
      publishedAt: daysAgoIso(2),
      engagement: { favorite: 50 },
      tagIds: [bothBounds, upperOnly],
    }),
    // 上下限都填了时行为不变：低于下限仍然落选。
    item({
      title: "低于下限",
      publishedAt: daysAgoIso(3),
      engagement: { favorite: 50 },
      tagIds: [bothBounds],
    }),
  ]);
  assert.equal((await itemDetail(server, pushedId(pushed, 0))).rejectionReason, null);
  assert.equal((await itemDetail(server, pushedId(pushed, 1))).rejectionReason, null);
  assert.equal((await itemDetail(server, pushedId(pushed, 2))).rejectionReason, "out_of_range");
  assert.deepEqual(await freshTitles(server), ["多标签含下限为空", "下限为空"]);
});

test("落选接口按原因、信源、标签筛选，坏参数返回 400，详情带原因", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "主题 A");
  const tagA = await createTag(server, topicA, "标签 A");
  const topicB = await createTopic(server, "主题 B");
  const tagB = await createTag(server, topicB, "标签 B");
  await saveLimit(server, tagA, "bilibili", 1000, null);
  await saveLimit(server, tagB, "x", 1000, null);
  await createRule(server, { kind: "block", matchType: "keyword", pattern: "屏蔽" });

  const pushed = await push(server, "bilibili", [
    item({
      title: "B站超出",
      publishedAt: daysAgoIso(4),
      engagement: { favorite: 100 },
      tagIds: [tagA],
    }),
    item({
      title: "被屏蔽的",
      publishedAt: daysAgoIso(2),
      engagement: { favorite: 5000 },
      tagIds: [tagA],
    }),
    item({
      title: "未知时间落选",
      engagement: { favorite: 100 },
      tagIds: [tagA],
    }),
  ]);
  const pushedX = await push(server, "x", [
    item({
      title: "X超出",
      publishedAt: daysAgoIso(3),
      engagement: { like: 100 },
      tagIds: [tagB],
    }),
    item({
      title: "点过踩的",
      publishedAt: daysAgoIso(1),
      engagement: { like: 5000 },
      tagIds: [tagB],
    }),
  ]);
  await feedback(server, pushedId(pushedX, 1), "down");

  const all = await rejectedFeed(server);
  assert.deepEqual(
    all.map((entry) => entry.title),
    ["点过踩的", "X超出", "未知时间落选", "被屏蔽的", "B站超出"],
  );
  assert.deepEqual(
    Object.fromEntries(all.map((entry) => [entry.title, entry.rejectionReason])),
    {
      点过踩的: "disliked",
      被屏蔽的: "blocked",
      X超出: "out_of_range",
      B站超出: "out_of_range",
      未知时间落选: "out_of_range",
    },
  );
  // 每条落选条目都必须带原因。
  assert.ok(all.every((entry) => typeof entry.rejectionReason === "string"));

  const byReason = await rejectedFeed(server, "&reason=out_of_range");
  assert.deepEqual(
    byReason.map((entry) => entry.title),
    ["X超出", "未知时间落选", "B站超出"],
  );
  const bySource = await rejectedFeed(server, "&source=x");
  assert.deepEqual(
    bySource.map((entry) => entry.title),
    ["点过踩的", "X超出"],
  );
  const byTag = await rejectedFeed(server, `&tagId=${tagA}`);
  assert.deepEqual(
    byTag.map((entry) => entry.title),
    ["未知时间落选", "被屏蔽的", "B站超出"],
  );
  const byTopic = await rejectedFeed(server, `&topicId=${topicB}`);
  assert.deepEqual(
    byTopic.map((entry) => entry.title),
    ["点过踩的", "X超出"],
  );
  const combined = await rejectedFeed(server, "&reason=out_of_range&source=x");
  assert.deepEqual(
    combined.map((entry) => entry.title),
    ["X超出"],
  );

  const invalidReason = await requestJson<{ error: string }>(`${server.baseUrl}/api/feed?view=rejected&reason=bogus`);
  assert.equal(invalidReason.status, 400);
  assert.equal(invalidReason.body.error, "invalid_query");
  const invalidSource = await requestJson<{ error: string }>(`${server.baseUrl}/api/feed?view=rejected&source=twitter`);
  assert.equal(invalidSource.status, 400);
  assert.equal(invalidSource.body.error, "invalid_query");
  const invalidView = await requestJson<{ error: string }>(`${server.baseUrl}/api/feed?view=rejects`);
  assert.equal(invalidView.status, 400);

  // 其它视图收到 reason/source 时直接忽略，不影响读取。
  const freshIgnoringParams = await fetch(`${server.baseUrl}/api/feed?view=fresh&reason=bogus&source=bogus`);
  assert.equal(freshIgnoringParams.status, 200);
  const likedIgnoringParams = await fetch(`${server.baseUrl}/api/feed?view=liked&reason=bogus`);
  assert.equal(likedIgnoringParams.status, 200);

  const detail = await itemDetail(server, pushedId(pushed, 0));
  assert.equal(detail.rejectionReason, "out_of_range");
});

test("发布时间超过时效门槛判为 out_of_range；正好 20 天、未知时间放行", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const fixedNow = Date.parse("2026-12-16T12:00:00.000Z");
  const originalNow = Date.now;
  Date.now = () => fixedNow;
  let pushed: IngestResponse;
  try {
    pushed = await push(server, "bilibili", [
      item({ title: "正好 20 天", publishedAt: new Date(fixedNow - 20 * DAY_MS).toISOString() }),
      item({ title: "超过 20 天 1 毫秒", publishedAt: new Date(fixedNow - 20 * DAY_MS - 1).toISOString() }),
      item({ title: "19 天内", publishedAt: new Date(fixedNow - 19 * DAY_MS).toISOString() }),
      item({ title: "没有发布时间" }),
      item({ title: "时间解析不了", publishedAt: "not-a-date" }),
    ]);
  } finally {
    Date.now = originalNow;
  }

  assert.equal((await itemDetail(server, pushedId(pushed, 0))).rejectionReason, null);
  assert.equal((await itemDetail(server, pushedId(pushed, 1))).rejectionReason, "out_of_range");
  assert.equal((await itemDetail(server, pushedId(pushed, 2))).rejectionReason, null);
  assert.equal((await itemDetail(server, pushedId(pushed, 3))).rejectionReason, null);
  assert.equal((await itemDetail(server, pushedId(pushed, 4))).rejectionReason, null);

  assert.deepEqual((await freshTitles(server)).sort(), ["19 天内", "时间解析不了", "没有发布时间", "正好 20 天"].sort());
  assert.deepEqual(
    (await rejectedFeed(server)).map((entry) => [entry.title, entry.rejectionReason]),
    [["超过 20 天 1 毫秒", "out_of_range"]],
  );
});

test("修改 maxAgeDays 后存量条目立即按新门槛重判", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "bilibili", [
    item({ title: "10 天前的条目", publishedAt: daysAgoIso(10) }),
  ]);
  const id = pushedId(pushed, 0);
  assert.equal((await itemDetail(server, id)).rejectionReason, null);

  await updateSettings(server, { maxAgeDays: 5 });
  assert.equal((await itemDetail(server, id)).rejectionReason, "out_of_range");
  assert.deepEqual(await freshTitles(server), []);
  assert.deepEqual(
    (await rejectedFeed(server, "&reason=out_of_range")).map((entry) => entry.title),
    ["10 天前的条目"],
  );

  // 门槛放宽后同一个条目要恢复，不能残留旧的 out_of_range。
  await updateSettings(server, { maxAgeDays: 15 });
  assert.equal((await itemDetail(server, id)).rejectionReason, null);
  assert.deepEqual(await freshTitles(server), ["10 天前的条目"]);
  assert.deepEqual(await rejectedFeed(server), []);
});

test("启动时按当前 max_age_days 重判旧版本遗留的存量条目", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "bilibili", [
    item({ title: "升级前的旧条目", publishedAt: daysAgoIso(1) }),
  ]);
  const id = pushedId(pushed, 0);
  assert.equal((await itemDetail(server, id)).rejectionReason, null);

  withDb(server.dbPath, (db) => {
    db.prepare("UPDATE items SET published_at = ?, rejection_reason = NULL WHERE id = ?").run(daysAgoIso(30), id);
    // 模拟升级前的规则指纹（旧版本只对规则表做哈希，无规则时是空串哈希）。
    const legacyFingerprint = createHash("sha256").update("", "utf8").digest("hex");
    db.prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES ('rules_fingerprint', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(legacyFingerprint);
    ensureRulesConsistent(db);
  });

  assert.equal((await itemDetail(server, id)).rejectionReason, "out_of_range");
  assert.deepEqual(await freshTitles(server), []);
});

test("有反馈的老条目行为不变：👍 不写 out_of_range，👎 仍是 disliked", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const pushed = await push(server, "bilibili", [
    item({ title: "老条目点过赞", publishedAt: daysAgoIso(30) }),
    item({ title: "老条目点过踩", publishedAt: daysAgoIso(30) }),
  ]);
  const upId = pushedId(pushed, 0);
  const downId = pushedId(pushed, 1);
  assert.equal((await itemDetail(server, upId)).rejectionReason, "out_of_range");
  assert.equal((await itemDetail(server, downId)).rejectionReason, "out_of_range");

  await feedback(server, upId, "up", "有用");
  await feedback(server, downId, "down", "不感兴趣");
  assert.equal((await itemDetail(server, upId)).rejectionReason, null);
  assert.equal((await itemDetail(server, downId)).rejectionReason, "disliked");

  // 再次触发全库重判：老条目仍然超龄，但不能覆盖反馈决定的落点。
  await updateSettings(server, { maxAgeDays: 20 });
  assert.equal((await itemDetail(server, upId)).rejectionReason, null);
  assert.equal((await itemDetail(server, downId)).rejectionReason, "disliked");
  assert.deepEqual(await likedTitles(server), ["老条目点过赞"]);
  assert.deepEqual(
    (await rejectedFeed(server, "&reason=disliked")).map((entry) => entry.title),
    ["老条目点过踩"],
  );
  assert.deepEqual(await rejectedFeed(server, "&reason=out_of_range"), []);
});
