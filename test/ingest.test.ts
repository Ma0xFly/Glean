import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import net from "node:net";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "ingest-test-token";

interface PushResult {
  status: number;
  body: Record<string, unknown>;
}

async function push(server: TestServer, payload: unknown): Promise<PushResult> {
  const response = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function postFailure(server: TestServer, payload: unknown): Promise<PushResult> {
  const response = await fetch(`${server.baseUrl}/api/ingest/failure`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
}

/** 测试要在没有读取接口时核对落库状态，直接打开同一个临时库。 */
function openDb(server: TestServer): DatabaseSync {
  return new DatabaseSync(server.dbPath);
}

function countRows(db: DatabaseSync, sql: string, ...params: (string | number)[]): number {
  const row = db.prepare(sql).get(...params) as { n: number };
  return row.n;
}

function seedTags(dbPath: string): { firstTagId: number; secondTagId: number; keywordId: number } {
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("INSERT INTO topics (name) VALUES (?)").run("主题");
    const topicRow = db.prepare("SELECT id FROM topics").get() as { id: number };
    const topicId = Number(topicRow.id);
    const firstTagId = Number(db.prepare("INSERT INTO tags (topic_id, name) VALUES (?, ?)").run(topicId, "标签一").lastInsertRowid);
    const secondTagId = Number(db.prepare("INSERT INTO tags (topic_id, name) VALUES (?, ?)").run(topicId, "标签二").lastInsertRowid);
    const keywordId = Number(
      db.prepare("INSERT INTO keywords (tag_id, source, search_term) VALUES (?, 'bilibili', ?)").run(firstTagId, "搜索词").lastInsertRowid,
    );
    return { firstTagId, secondTagId, keywordId };
  } finally {
    db.close();
  }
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

test("必填字段与计数守恒：无效条目不入库，各项计数之和等于收到数", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());
  const db = openDb(server);
  t.after(() => db.close());

  const valid = item({
    author: "作者",
    publishedAt: "2026-01-02T03:04:05+08:00",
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
  assert.equal(countRows(db, "SELECT COUNT(*) AS n FROM items"), 1);

  const row = db
    .prepare(
      "SELECT source, collection_method, search_term, collection_conditions, title, author, published_at, summary, content, transcript, engagement, external_id, content_hash FROM items",
    )
    .get() as Record<string, string | null>;
  assert.equal(row.source, "bilibili");
  assert.equal(row.collection_method, "account");
  assert.equal(row.search_term, "搜索词");
  assert.equal(row.collection_conditions, JSON.stringify({ order: "favorite", windowDays: 7 }));
  assert.equal(row.title, "标题");
  assert.equal(row.author, "作者");
  assert.equal(row.published_at, "2026-01-01T19:04:05.000Z");
  assert.equal(row.summary, "简介");
  assert.equal(row.content, "全文");
  assert.equal(row.transcript, "字幕");
  assert.equal(row.engagement, JSON.stringify({ likes: 12, views: 300 }));
  assert.equal(row.external_id, "bv-external-1");
  assert.equal(typeof row.content_hash, "string");
  assert.equal(row.content_hash?.length, 64);
});

test("超过 500 条时拒绝整批，不写条目也不写运行记录", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());
  const db = openDb(server);
  t.after(() => db.close());

  const response = await push(server, {
    source: "x",
    items: Array.from({ length: 501 }, (_, index) => item({ url: `https://example.com/${index}` })),
  });

  assert.equal(response.status, 400);
  assert.equal(countRows(db, "SELECT COUNT(*) AS n FROM items"), 0);
  assert.equal(countRows(db, "SELECT COUNT(*) AS n FROM collection_runs"), 0);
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
  const db = openDb(server);
  t.after(() => db.close());

  const first = await push(server, {
    source: "wechat",
    items: [item({ url: "https://www.example.com/post/?utm_source=x&b=2&a=1#section" })],
  });
  assert.equal(first.body.inserted, 1);

  const variant = await push(server, {
    source: "wechat",
    items: [item({ url: "https://example.com/post?a=1&b=2&fbclid=tracking#other" })],
  });
  assert.equal(variant.body.unchanged, 1);
  assert.equal(variant.body.inserted, 0);
  assert.equal(countRows(db, "SELECT COUNT(*) AS n FROM items"), 1);
  const regularUrlRow = db.prepare("SELECT url_normalized FROM items WHERE source = 'wechat' ORDER BY id LIMIT 1").get() as { url_normalized: string };
  assert.equal(regularUrlRow.url_normalized, "https://example.com/post?a=1&b=2");

  const wechatFirst = await push(server, {
    source: "wechat",
    items: [item({ url: "https://mp.weixin.qq.com/s?__biz=abc&mid=100&idx=2&sn=def&scene=21&chksm=xyz#rd" })],
  });
  assert.equal(wechatFirst.body.inserted, 1);

  const wechatSame = await push(server, {
    source: "wechat",
    items: [item({ url: "https://mp.weixin.qq.com/s?sn=def&idx=2&mid=100&__biz=abc&sessionid=999&clicktime=123" })],
  });
  assert.equal(wechatSame.body.unchanged, 1);

  const wechatDifferentArticle = await push(server, {
    source: "wechat",
    items: [item({ url: "https://mp.weixin.qq.com/s?__biz=abc&mid=100&idx=2&sn=DIFFERENT" })],
  });
  assert.equal(wechatDifferentArticle.body.inserted, 1);
  assert.equal(countRows(db, "SELECT COUNT(*) AS n FROM items"), 3);
});

test("内容没变只更新 last_seen；内容变化才更新并重置模型状态", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());
  const db = openDb(server);
  t.after(() => db.close());

  const url = `https://example.com/${randomUUID()}`;
  const first = await push(server, { source: "x", items: [item({ url, title: "原标题", summary: "简介" })] });
  assert.equal(first.body.inserted, 1);

  const itemIdRow = db.prepare("SELECT id FROM items").get() as { id: number };
  const itemId = itemIdRow.id;
  db.prepare("UPDATE items SET model_status = 'done', rejection_reason = 'disliked', last_seen_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(itemId);
  const originalHashRow = db.prepare("SELECT content_hash FROM items WHERE id = ?").get(itemId) as { content_hash: string };
  const originalHash = originalHashRow.content_hash;

  const same = await push(server, { source: "x", items: [item({ url: url.replace("https://", "https://www."), title: "原标题", summary: "简介", transcript: null })] });
  assert.equal(same.body.unchanged, 1);
  const unchangedRow = db.prepare("SELECT model_status, rejection_reason, content_hash, last_seen_at FROM items WHERE id = ?").get(itemId) as Record<string, string>;
  assert.equal(unchangedRow.model_status, "done");
  assert.equal(unchangedRow.rejection_reason, "disliked");
  assert.equal(unchangedRow.content_hash, originalHash);
  assert.notEqual(unchangedRow.last_seen_at, "2020-01-01T00:00:00.000Z");

  const changed = await push(server, { source: "x", items: [item({ url, title: "新标题", summary: "简介", transcript: "新字幕" })] });
  assert.equal(changed.body.updated, 1);
  const changedRow = db.prepare("SELECT title, model_status, rejection_reason, content_hash, last_seen_at FROM items WHERE id = ?").get(itemId) as Record<string, string>;
  assert.equal(changedRow.title, "新标题");
  assert.equal(changedRow.model_status, "pending");
  assert.equal(changedRow.rejection_reason, null);
  assert.notEqual(changedRow.content_hash, originalHash);
});

test("发布时间解析成 ISO UTC；解析不了按未知存 NULL 且条目不丢", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());
  const db = openDb(server);
  t.after(() => db.close());

  const response = await push(server, {
    source: "bilibili",
    items: [
      item({ url: "https://example.com/known-time", publishedAt: "2026-05-06T07:08:09+02:00" }),
      item({ url: "https://example.com/unknown-time", publishedAt: "不是日期" }),
    ],
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.inserted, 2);
  const rows = db.prepare("SELECT url_normalized, published_at FROM items ORDER BY url_normalized").all() as { url_normalized: string; published_at: string | null }[];
  assert.deepEqual(
    rows.map((row) => [row.url_normalized, row.published_at]),
    [
      ["https://example.com/known-time", "2026-05-06T05:08:09.000Z"],
      ["https://example.com/unknown-time", null],
    ],
  );
});

test("一条条目属于多个标签时全部记录，keywordId 写进对应关系", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());
  const { firstTagId, secondTagId, keywordId } = seedTags(server.dbPath);
  const db = openDb(server);
  t.after(() => db.close());

  const response = await push(server, {
    source: "bilibili",
    items: [item({ tagIds: [firstTagId, secondTagId], keywordId })],
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.inserted, 1);
  const linkRows = db.prepare("SELECT tag_id, keyword_id FROM item_tags ORDER BY tag_id").all() as { tag_id: number; keyword_id: number | null }[];
  assert.deepEqual(linkRows.map((row) => ({ ...row })), [
    { tag_id: firstTagId, keyword_id: keywordId },
    { tag_id: secondTagId, keyword_id: keywordId },
  ]);
});

test("tagId 或 keywordId 不存在时整批 4xx，且不产生部分写入", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());
  const { firstTagId } = seedTags(server.dbPath);
  const db = openDb(server);
  t.after(() => db.close());

  const missingTag = await push(server, {
    source: "bilibili",
    items: [item({ tagIds: [firstTagId] }), item({ tagIds: [999_999] })],
  });
  assert.equal(missingTag.status, 400);
  assert.match(JSON.stringify(missingTag.body), /999999/);
  assert.equal(countRows(db, "SELECT COUNT(*) AS n FROM items"), 0);
  assert.equal(countRows(db, "SELECT COUNT(*) AS n FROM item_tags"), 0);
  assert.equal(countRows(db, "SELECT COUNT(*) AS n FROM collection_runs"), 0);

  const missingKeyword = await push(server, {
    source: "bilibili",
    items: [item({ tagIds: [firstTagId], keywordId: 888_888 })],
  });
  assert.equal(missingKeyword.status, 400);
  assert.match(JSON.stringify(missingKeyword.body), /888888/);
  assert.equal(countRows(db, "SELECT COUNT(*) AS n FROM items"), 0);
});

test("每次成功推送写一条采集运行记录", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());
  const db = openDb(server);
  t.after(() => db.close());

  const response = await push(server, {
    source: "wechat",
    items: [item(), item(), { title: "缺网址" }],
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.inserted, 2);

  const runs = db.prepare("SELECT source, status, received_count, inserted_count, started_at, finished_at, error FROM collection_runs").all() as Record<string, string | number | null>[];
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.source, "wechat");
  assert.equal(runs[0]!.status, "succeeded");
  assert.equal(runs[0]!.received_count, 3);
  assert.equal(runs[0]!.inserted_count, 2);
  assert.equal(typeof runs[0]!.started_at, "string");
  assert.equal(typeof runs[0]!.finished_at, "string");
  assert.equal(runs[0]!.error, null);
});

test("采集失败上报写一条失败记录并返回记录 id", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());
  const db = openDb(server);
  t.after(() => db.close());

  const response = await postFailure(server, {
    source: "x",
    error: "搜索接口超时",
    startedAt: "2026-06-01T00:00:00.000Z",
  });

  assert.equal(response.status, 200);
  assert.equal(typeof response.body.id, "number");
  const runs = db.prepare("SELECT id, source, status, started_at, finished_at, error FROM collection_runs").all() as Record<string, string | number | null>[];
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.id, response.body.id);
  assert.equal(runs[0]!.source, "x");
  assert.equal(runs[0]!.status, "failed");
  assert.equal(runs[0]!.started_at, "2026-06-01T00:00:00.000Z");
  assert.equal(typeof runs[0]!.finished_at, "string");
  assert.equal(runs[0]!.error, "搜索接口超时");
});

test("失败上报缺少必要字段时返回 400", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const missingError = await postFailure(server, { source: "x" });
  assert.equal(missingError.status, 400);

  const unknownSource = await postFailure(server, { source: "zhihu", error: "失败" });
  assert.equal(unknownSource.status, 400);
});
