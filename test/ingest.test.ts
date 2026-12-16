import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import net from "node:net";
import test from "node:test";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "ingest-test-token";

interface IngestResult {
  id: number | null;
  url: string | null;
  outcome: "inserted" | "updated" | "unchanged" | "invalid";
}

interface IngestResponse {
  ok: boolean;
  source: string;
  received: number;
  inserted: number;
  updated: number;
  unchanged: number;
  invalid: number;
  runId: number;
  results: IngestResult[];
}

interface PushResult {
  status: number;
  body: Partial<IngestResponse> & Record<string, unknown>;
}

interface FeedTag {
  id: number;
  name: string;
  topicId: number;
  topicName: string;
  keywordId: number | null;
}

interface FeedItem {
  id: number;
  source: string;
  url: string;
  title: string;
  author: string | null;
  publishedAt: string | null;
  engagement: Record<string, unknown> | null;
  tags: FeedTag[];
}

interface ItemDetail extends FeedItem {
  collectionMethod: string;
  searchTerm: string | null;
  collectionConditions: Record<string, unknown> | null;
  summary: string | null;
  content: string | null;
  transcript: string | null;
  feedback: { verdict: string; reason: string | null; createdAt: string } | null;
  rejectionReason: string | null;
}

interface RunRecord {
  id: number;
  status: string;
  receivedCount: number;
  insertedCount: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

interface RunsPayload {
  runs: { source: string; run: RunRecord | null }[];
}

async function push(server: TestServer, payload: unknown): Promise<PushResult> {
  const response = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: (await response.json()) as PushResult["body"] };
}

async function postFailure(server: TestServer, payload: unknown): Promise<PushResult> {
  const response = await fetch(`${server.baseUrl}/api/ingest/failure`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: (await response.json()) as PushResult["body"] };
}

async function adminJson<T>(server: TestServer, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${server.baseUrl}/api/admin${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(response.ok, `${method} ${path} 返回 ${response.status}: ${await response.clone().text()}`);
  return (await response.json()) as T;
}

async function createTopic(server: TestServer, name: string): Promise<number> {
  return (await adminJson<{ id: number }>(server, "POST", "/topics", { name })).id;
}

async function createTag(server: TestServer, topicId: number, name: string): Promise<number> {
  return (await adminJson<{ id: number }>(server, "POST", "/tags", { topicId, name })).id;
}

async function createKeyword(server: TestServer, tagId: number, searchTerm: string): Promise<number> {
  return (
    await adminJson<{ id: number }>(server, "POST", "/keywords", { tagId, source: "bilibili", searchTerm })
  ).id;
}

async function getFeed(server: TestServer): Promise<FeedItem[]> {
  const response = await fetch(`${server.baseUrl}/api/feed`);
  assert.equal(response.status, 200);
  return ((await response.json()) as { items: FeedItem[] }).items;
}

async function getDetail(server: TestServer, id: number): Promise<ItemDetail> {
  const response = await fetch(`${server.baseUrl}/api/items/${id}`);
  assert.equal(response.status, 200);
  return ((await response.json()) as { item: ItemDetail }).item;
}

async function getRuns(server: TestServer): Promise<RunsPayload> {
  const response = await fetch(`${server.baseUrl}/api/collection-runs`);
  assert.equal(response.status, 200);
  return (await response.json()) as RunsPayload;
}

function runOf(runs: RunsPayload, source: string): RunRecord | null {
  const entry = runs.runs.find((candidate) => candidate.source === source);
  assert.ok(entry, `应该有 ${source} 这一行`);
  return entry.run;
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
}

/** 发一个声明了超大 Content-Length 的请求，避免测试真的分配几十 MB。 */
function oversizedRequest(baseUrl: string): Promise<string> {
  const { hostname, port } = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), hostname, () => {
      socket.write(
        [
          "POST /api/ingest HTTP/1.1",
          `Host: ${hostname}`,
          `Authorization: Bearer ${TOKEN}`,
          "Content-Type: application/json",
          `Content-Length: ${64 * 1024 * 1024 + 1}`,
          "Connection: close",
          "",
          "{",
        ].join("\r\n"),
      );
    });
    let received = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      received += chunk;
      if (received.includes("\r\n\r\n")) {
        socket.destroy();
        resolve(received);
      }
    });
    socket.on("error", (error) => {
      if (received) resolve(received);
      else reject(error);
    });
    socket.on("end", () => resolve(received));
  });
}

test("必填字段与计数守恒：无效条目不入库，每一条都有按请求顺序的结果", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const validUrl = "https://example.com/ingest-valid";
  const validInstant = new Date(Date.now() - 2 * 86_400_000);
  const validBeijing = new Date(validInstant.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19);
  const validPublishedAt = `${validBeijing}+08:00`;
  const valid = item({
    url: validUrl,
    author: "作者",
    publishedAt: validPublishedAt,
    summary: "简介",
    content: "全文",
    transcript: "字幕",
    engagement: { likes: 12, views: 300 },
    externalId: "bv-external-1",
    collectionMethod: "account",
    searchTerm: "搜索词",
    collectionConditions: { order: "favorite", windowDays: 7 },
  });
  const response = await push(server, {
    source: "bilibili",
    items: [
      valid,
      { url: "https://example.com/no-title" },
      { title: "没有网址" },
      item({ url: "不是网址" }),
      item({ title: "   " }),
    ],
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.received, 5);
  assert.equal(response.body.inserted, 1);
  assert.equal(response.body.updated, 0);
  assert.equal(response.body.unchanged, 0);
  assert.equal(response.body.invalid, 4);
  assert.equal(
    Number(response.body.inserted) + Number(response.body.updated) + Number(response.body.unchanged) + Number(response.body.invalid),
    response.body.received,
  );

  const results = response.body.results ?? [];
  assert.equal(results.length, 5);
  assert.equal(typeof results[0]!.id, "number");
  assert.deepEqual(results[0], { id: results[0]!.id, url: validUrl, outcome: "inserted" });
  for (const result of results.slice(1)) {
    assert.deepEqual(result, { id: null, url: null, outcome: "invalid" });
  }

  const items = await getFeed(server);
  assert.equal(items.length, 1);
  const id = results[0]!.id!;
  const detail = await getDetail(server, id);
  assert.equal(detail.source, "bilibili");
  assert.equal(detail.collectionMethod, "account");
  assert.equal(detail.searchTerm, "搜索词");
  assert.deepEqual(detail.collectionConditions, { order: "favorite", windowDays: 7 });
  assert.equal(detail.title, "标题");
  assert.equal(detail.author, "作者");
  assert.equal(detail.publishedAt, new Date(validPublishedAt).toISOString());
  assert.equal(detail.summary, "简介");
  assert.equal(detail.content, "全文");
  assert.equal(detail.transcript, "字幕");
  assert.deepEqual(detail.engagement, { likes: 12, views: 300 });
});

test("同信源外部编号撞车时后一条无效，不覆盖已有条目", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const first = await push(server, {
    source: "bilibili",
    items: [item({ url: "https://example.com/external-first", externalId: "same-id" })],
  });
  const second = await push(server, {
    source: "bilibili",
    items: [item({ url: "https://example.com/external-second", externalId: "same-id" })],
  });

  assert.equal(first.status, 200);
  assert.equal(first.body.inserted, 1);
  assert.equal(second.status, 200);
  assert.equal(second.body.inserted, 0);
  assert.equal(second.body.invalid, 1);
  assert.deepEqual(second.body.results?.[0], { id: null, url: "https://example.com/external-second", outcome: "invalid" });
  assert.deepEqual(
    (await getFeed(server)).map((entry) => entry.url),
    ["https://example.com/external-first"],
  );
});

test("超过 500 条时拒绝整批，不写条目也不写运行记录", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const response = await push(server, {
    source: "x",
    items: Array.from({ length: 501 }, (_, index) => item({ url: `https://example.com/${index}` })),
  });

  assert.equal(response.status, 400);
  assert.equal((await getFeed(server)).length, 0);
  const runs = await getRuns(server);
  for (const entry of runs.runs) assert.equal(entry.run, null);
});

test("请求体超过上限时返回 413 JSON", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const raw = await oversizedRequest(server.baseUrl);
  assert.match(raw, /^HTTP\/1\.[01] 413 /);
  assert.match(raw, /payload_too_large/);
});

test("来源必填且只接受四种信源，items 必须是数组", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const missingSource = await push(server, { items: [] });
  assert.equal(missingSource.status, 400);

  const unknownSource = await push(server, { source: "zhihu", items: [] });
  assert.equal(unknownSource.status, 400);

  const notArray = await push(server, { source: "x", items: {} });
  assert.equal(notArray.status, 400);
});

test("网址归一化后去重：追踪参数、锚点、公众号四个必要参数", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const first = await push(server, {
    source: "wechat",
    items: [item({ title: "普通文章", url: "https://www.example.com/post/?utm_source=x&b=2&a=1#section" })],
  });
  assert.equal(first.body.inserted, 1);
  assert.equal(first.body.results?.[0]?.url, "https://example.com/post?a=1&b=2");

  const variant = await push(server, {
    source: "wechat",
    items: [item({ title: "普通文章", url: "https://example.com/post?a=1&b=2&fbclid=tracking#other" })],
  });
  assert.equal(variant.body.unchanged, 1);
  assert.equal(variant.body.inserted, 0);
  assert.equal(variant.body.results?.[0]?.id, first.body.results?.[0]?.id);

  const wechatFirst = await push(server, {
    source: "wechat",
    items: [
      item({ title: "公众号文章", url: "https://mp.weixin.qq.com/s?__biz=abc&mid=100&idx=2&sn=def&scene=21&chksm=xyz#rd" }),
    ],
  });
  assert.equal(wechatFirst.body.inserted, 1);

  const wechatSame = await push(server, {
    source: "wechat",
    items: [item({ title: "公众号文章", url: "https://mp.weixin.qq.com/s?sn=def&idx=2&mid=100&__biz=abc&sessionid=999&clicktime=123" })],
  });
  assert.equal(wechatSame.body.unchanged, 1);

  const wechatDifferentArticle = await push(server, {
    source: "wechat",
    items: [item({ title: "另一篇文章", url: "https://mp.weixin.qq.com/s?__biz=abc&mid=100&idx=2&sn=DIFFERENT" })],
  });
  assert.equal(wechatDifferentArticle.body.inserted, 1);
  assert.deepEqual(
    (await getFeed(server)).map((entry) => entry.title).sort(),
    ["公众号文章", "另一篇文章", "普通文章"],
  );
});

test("B站 分享追踪参数不改变条目身份", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const base = "https://www.bilibili.com/video/BV1example";
  const first = await push(server, { source: "bilibili", items: [item({ title: "示例视频", url: base })] });
  assert.equal(first.body.inserted, 1);
  const itemId = first.body.results?.[0]?.id;

  // 分享链接会带不同的追踪参数；去掉之后应该落到同一个归一化网址。
  const tracking = [
    "spm_id_from=333.1007",
    "vd_source=abc",
    "share_medium=android",
    "share_plat=android",
    "share_session_id=123",
    "share_tag=abc",
    "unique_k=xyz",
  ];
  for (const query of tracking) {
    const result = await push(server, { source: "bilibili", items: [item({ title: "示例视频", url: `${base}?${query}` })] });
    assert.equal(result.body.unchanged, 1, `参数 ${query} 应视为同一个网址`);
    assert.equal(result.body.inserted, 0);
    assert.equal(result.body.results?.[0]?.id, itemId);
  }
  // 带信源内部编号时，追踪参数也不能让同一条视频被判成编号冲突而无效。
  const idBase = "https://www.bilibili.com/video/BV1withid";
  const firstWithId = await push(server, {
    source: "bilibili",
    items: [item({ title: "带编号视频", url: idBase, externalId: "BV1withid" })],
  });
  assert.equal(firstWithId.body.inserted, 1);

  const secondWithId = await push(server, {
    source: "bilibili",
    items: [item({ title: "带编号视频", url: `${idBase}?vd_source=abc`, externalId: "BV1withid" })],
  });
  assert.equal(secondWithId.body.unchanged, 1);
  assert.equal(secondWithId.body.invalid, 0);
  assert.equal(secondWithId.body.results?.[0]?.id, firstWithId.body.results?.[0]?.id);

  assert.equal((await getFeed(server)).length, 2);
});

test("内容没变记为 unchanged，内容变化记为 updated 并更新详情", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const url = "https://example.com/content-change";
  const first = await push(server, { source: "x", items: [item({ url, title: "原标题", summary: "简介" })] });
  assert.equal(first.body.inserted, 1);
  const itemId = first.body.results?.[0]?.id;
  assert.equal(typeof itemId, "number");

  const same = await push(server, {
    source: "x",
    items: [item({ url: url.replace("https://", "https://www."), title: "原标题", summary: "简介", transcript: null })],
  });
  assert.equal(same.body.unchanged, 1);
  assert.equal(same.body.results?.[0]?.outcome, "unchanged");
  assert.equal(same.body.results?.[0]?.id, itemId);

  const changed = await push(server, {
    source: "x",
    items: [item({ url, title: "新标题", summary: "简介", transcript: "新字幕" })],
  });
  assert.equal(changed.body.updated, 1);
  assert.equal(changed.body.results?.[0]?.outcome, "updated");
  assert.equal(changed.body.results?.[0]?.id, itemId);

  const detail = await getDetail(server, itemId!);
  assert.equal(detail.title, "新标题");
  assert.equal(detail.transcript, "新字幕");
});

test("发布时间解析成 ISO UTC；解析不了按未知处理且条目不丢", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const knownInstant = new Date(Date.now() - 2 * 86_400_000);
  const knownWall = new Date(knownInstant.getTime() + 2 * 60 * 60 * 1000).toISOString().slice(0, 19);
  const knownPublishedAt = `${knownWall}+02:00`;
  const response = await push(server, {
    source: "bilibili",
    items: [
      item({ title: "已知时间", url: "https://example.com/known-time", publishedAt: knownPublishedAt }),
      item({ title: "未知时间", url: "https://example.com/unknown-time", publishedAt: "不是日期" }),
    ],
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.inserted, 2);
  const knownId = response.body.results?.[0]?.id;
  const unknownId = response.body.results?.[1]?.id;
  assert.equal(typeof knownId, "number");
  assert.equal(typeof unknownId, "number");
  assert.equal((await getDetail(server, knownId!)).publishedAt, new Date(knownPublishedAt).toISOString());
  assert.equal((await getDetail(server, unknownId!)).publishedAt, null);

  assert.deepEqual(
    (await getFeed(server)).map((entry) => entry.title),
    ["未知时间", "已知时间"],
  );
});

test("一条条目属于多个标签时，keywordId 只写在关键词所属标签上", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const firstTagId = await createTag(server, topicId, "标签一");
  const secondTagId = await createTag(server, topicId, "标签二");
  const keywordId = await createKeyword(server, firstTagId, "搜索词");

  const response = await push(server, {
    source: "bilibili",
    items: [item({ title: "多标签条目", tagIds: [firstTagId, secondTagId], keywordId })],
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.inserted, 1);
  const itemId = response.body.results?.[0]?.id;
  assert.equal(typeof itemId, "number");

  const expectedTags = [
    { id: firstTagId, name: "标签一", topicId, topicName: "主题", keywordId },
    { id: secondTagId, name: "标签二", topicId, topicName: "主题", keywordId: null },
  ];
  const detail = await getDetail(server, itemId!);
  assert.deepEqual(detail.tags, expectedTags);

  const feedItem = (await getFeed(server)).find((entry) => entry.id === itemId);
  assert.ok(feedItem);
  assert.deepEqual(feedItem.tags, expectedTags);
});

test("tagId 或 keywordId 不存在时整批 4xx，且不产生部分写入", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const topicId = await createTopic(server, "主题");
  const validTagId = await createTag(server, topicId, "标签");

  const missingTag = await push(server, {
    source: "bilibili",
    items: [item({ tagIds: [validTagId] }), item({ tagIds: [999_999] })],
  });
  assert.equal(missingTag.status, 400);
  assert.match(JSON.stringify(missingTag.body), /999999/);
  assert.equal((await getFeed(server)).length, 0);
  assert.equal(runOf(await getRuns(server), "bilibili"), null);

  const missingKeyword = await push(server, {
    source: "bilibili",
    items: [item({ tagIds: [validTagId], keywordId: 888_888 })],
  });
  assert.equal(missingKeyword.status, 400);
  assert.match(JSON.stringify(missingKeyword.body), /888888/);
  assert.equal((await getFeed(server)).length, 0);
});

test("每次成功推送写一条采集运行记录", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const response = await push(server, {
    source: "wechat",
    items: [item({ title: "一" }), item({ title: "二" }), { title: "缺网址" }],
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.inserted, 2);
  assert.equal(response.body.results?.[2]?.outcome, "invalid");

  const run = runOf(await getRuns(server), "wechat");
  assert.ok(run);
  assert.equal(run.id, response.body.runId);
  assert.equal(run.status, "succeeded");
  assert.equal(run.receivedCount, 3);
  assert.equal(run.insertedCount, 2);
  assert.equal(run.error, null);
  assert.match(run.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(run.finishedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
});

test("采集失败上报写一条失败记录并返回记录 id", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const response = await postFailure(server, {
    source: "x",
    error: "搜索接口超时",
    startedAt: "2026-06-01T00:00:00.000Z",
  });

  assert.equal(response.status, 200);
  assert.equal(typeof response.body.id, "number");
  const run = runOf(await getRuns(server), "x");
  assert.ok(run);
  assert.equal(run.id, response.body.id);
  assert.equal(run.status, "failed");
  assert.equal(run.startedAt, "2026-06-01T00:00:00.000Z");
  assert.match(run.finishedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(run.error, "搜索接口超时");
  assert.equal(run.receivedCount, 0);
  assert.equal(run.insertedCount, 0);
});

test("失败上报缺少必要字段时返回 400", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const missingError = await postFailure(server, { source: "x" });
  assert.equal(missingError.status, 400);

  const unknownSource = await postFailure(server, { source: "zhihu", error: "失败" });
  assert.equal(unknownSource.status, 400);
});
