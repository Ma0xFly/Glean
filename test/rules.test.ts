import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createApp } from "../src/server/app.ts";
import { openDatabase } from "../src/server/db.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "rules-test-token";

interface JsonResult<T> {
  status: number;
  body: T;
}

interface RulePayload {
  id: number;
  matchType: string;
  pattern: string;
  scope: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  hitCount: number;
}

interface RulesPayload {
  block: RulePayload[];
  exception: RulePayload[];
}

interface FeedPayload {
  items: { id: number; title: string }[];
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<JsonResult<T>> {
  const response = await fetch(url, init);
  return { status: response.status, body: (await response.json()) as T };
}

async function adminRules<T>(server: TestServer, method: string, path: string, body?: unknown): Promise<JsonResult<T>> {
  return requestJson<T>(`${server.baseUrl}/api/admin/rules${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function getRules(server: TestServer): Promise<RulesPayload> {
  const response = await adminRules<RulesPayload>(server, "GET", "");
  assert.equal(response.status, 200);
  return response.body;
}

async function createRule(server: TestServer, body: Record<string, unknown>): Promise<{ rule: RulePayload; affected: number }> {
  const response = await adminRules<{ rule: RulePayload; affected: number }>(server, "POST", "", body);
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body;
}

async function push(server: TestServer, source: string, items: Record<string, unknown>[]): Promise<Record<string, unknown>> {
  const response = await requestJson<Record<string, unknown>>(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source, items }),
  });
  assert.equal(response.status, 200);
  return response.body;
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
}

async function feedTitles(server: TestServer): Promise<string[]> {
  const response = await requestJson<FeedPayload>(`${server.baseUrl}/api/feed`);
  assert.equal(response.status, 200);
  return response.body.items.map((entry) => entry.title);
}

/** 少数断言要核对落选原因；打开同一个临时库读，不经过接口。 */
function withDb<T>(dbPath: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(dbPath);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

function itemIdByUrl(dbPath: string, url: string): number {
  return withDb(dbPath, (db) => {
    const row = db.prepare("SELECT id FROM items WHERE url = ?").get(url) as { id: number } | undefined;
    assert.ok(row, "条目应该已经入库");
    return row.id;
  });
}

function rejectionReason(dbPath: string, url: string): string | null {
  return withDb(dbPath, (db) => {
    const row = db.prepare("SELECT rejection_reason FROM items WHERE url = ?").get(url) as
      | { rejection_reason: string | null }
      | undefined;
    assert.ok(row, "条目应该已经入库");
    return row.rejection_reason;
  });
}

test("关键词规则不区分大小写，匹配标题和简介，被屏蔽的条目保留在库里", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const created = await createRule(server, { kind: "block", matchType: "keyword", pattern: "PROmO" });
  assert.equal(created.affected, 0);
  assert.equal(created.rule.pattern, "PROmO");
  assert.equal(created.rule.scope, "all");
  assert.equal(created.rule.enabled, true);
  assert.equal(created.rule.hitCount, 0);
  assert.match(created.rule.createdAt, /^\d{4}-\d{2}-\d{2}T/);

  const titleUrl = `https://example.com/${randomUUID()}`;
  const summaryUrl = `https://example.com/${randomUUID()}`;
  const authorUrl = `https://example.com/${randomUUID()}`;
  await push(server, "bilibili", [
    item({ title: "这是一条 Promo 内容", url: titleUrl }),
    item({ title: "正常标题", summary: "简介里提到 promotion 活动", url: summaryUrl }),
    item({ title: "只有作者名含关键词", author: "promo", url: authorUrl }),
  ]);

  // 关键词只看标题和简介，所以第三条（只有作者名含 promo）不会被屏蔽。
  assert.deepEqual(await feedTitles(server), ["只有作者名含关键词"]);
  const rules = await getRules(server);
  assert.equal(rules.block[0]!.hitCount, 2);

  const blockedId = itemIdByUrl(server.dbPath, titleUrl);
  const detail = await requestJson<{ item: { id: number; title: string } }>(`${server.baseUrl}/api/items/${blockedId}`);
  assert.equal(detail.status, 200, "被屏蔽的条目仍保留在库里，详情可读");
  assert.equal(detail.body.item.title, "这是一条 Promo 内容");
});

test("作者名只做精确匹配，正则只匹配标题和简介", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await createRule(server, { kind: "block", matchType: "author", pattern: "SomeAuthor" });
  await createRule(server, { kind: "block", matchType: "regex", pattern: "^广告[:：]" });

  await push(server, "x", [
    item({ title: "正常 1", author: "someauthor" }),
    item({ title: "正常 2", author: "SomeAuthor 本人" }),
    item({ title: "广告：这是软文" }),
    item({ title: "正常 3", summary: "广告：简介也有" }),
    item({ title: "正常 4", author: "广告：作者名不算" }),
  ]);

  // 作者名大小写不敏感但必须完全相等；正则不检查作者名。
  assert.deepEqual(await feedTitles(server), ["正常 4", "正常 2"]);
  const rules = await getRules(server);
  assert.equal(rules.block.find((rule) => rule.matchType === "author")!.hitCount, 1);
  assert.equal(rules.block.find((rule) => rule.matchType === "regex")!.hitCount, 2);
});

test("规则只对指定信源生效", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await createRule(server, { kind: "block", matchType: "keyword", pattern: "跨界", scope: "bilibili" });
  await push(server, "bilibili", [item({ title: "跨界内容的 B站 版" })]);
  await push(server, "x", [item({ title: "跨界内容的 X 版" })]);

  assert.deepEqual(await feedTitles(server), ["跨界内容的 X 版"]);
  const rules = await getRules(server);
  assert.equal(rules.block[0]!.scope, "bilibili");
  assert.equal(rules.block[0]!.hitCount, 1);
});

test("例外优先：命中例外规则的条目不屏蔽，也不写命中记录", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await createRule(server, { kind: "block", matchType: "keyword", pattern: "打折" });
  await push(server, "bilibili", [
    item({ title: "限时好价 打折" }),
    item({ title: "打折促销" }),
  ]);
  assert.deepEqual(await feedTitles(server), []);

  const exception = await createRule(server, { kind: "exception", matchType: "keyword", pattern: "限时好价" });
  assert.equal(exception.affected, 1, "新增例外后已有条目立即重判");

  assert.deepEqual(await feedTitles(server), ["限时好价 打折"]);
  let rules = await getRules(server);
  assert.equal(rules.block[0]!.hitCount, 1, "例外命中的条目不写屏蔽命中");
  assert.equal(rules.exception[0]!.hitCount, 0);

  // 新入库的条目同样先看例外，再决定是否屏蔽。
  await push(server, "bilibili", [item({ title: "限时好价 又打折" })]);
  assert.deepEqual(await feedTitles(server), ["限时好价 又打折", "限时好价 打折"]);
  rules = await getRules(server);
  assert.equal(rules.block[0]!.hitCount, 1);
});

test("规则新增、修改、启停、删除后立刻重判，并返回受影响计数", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await push(server, "manual", [item({ title: "猫" }), item({ title: "狗" })]);

  const created = await createRule(server, { kind: "block", matchType: "keyword", pattern: "猫" });
  assert.equal(created.affected, 1);
  assert.deepEqual(await feedTitles(server), ["狗"]);

  const changed = await adminRules<{ rule: RulePayload; affected: number }>(
    server,
    "PATCH",
    `/block/${created.rule.id}`,
    { pattern: "狗" },
  );
  assert.equal(changed.status, 200);
  assert.equal(changed.body.affected, 2, "换关键词后一条恢复、另一条被屏蔽");
  assert.deepEqual(await feedTitles(server), ["猫"]);
  assert.equal((await getRules(server)).block[0]!.hitCount, 1);

  const disabled = await adminRules<{ rule: RulePayload; affected: number }>(
    server,
    "PATCH",
    `/block/${created.rule.id}`,
    { enabled: false },
  );
  assert.equal(disabled.body.affected, 1);
  assert.equal(disabled.body.rule.enabled, false);
  assert.deepEqual(await feedTitles(server), ["狗", "猫"]);
  assert.equal((await getRules(server)).block[0]!.hitCount, 0);

  const reenabled = await adminRules<{ rule: RulePayload; affected: number }>(
    server,
    "PATCH",
    `/block/${created.rule.id}`,
    { enabled: true },
  );
  assert.equal(reenabled.body.affected, 1);
  assert.deepEqual(await feedTitles(server), ["猫"]);

  const deleted = await adminRules<{ ok: boolean; affected: number }>(server, "DELETE", `/block/${created.rule.id}`);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.affected, 1);
  assert.deepEqual(await feedTitles(server), ["狗", "猫"]);
  assert.deepEqual((await getRules(server)).block, []);
});

test("停用或删除规则后被屏蔽条目恢复原位，其它落选原因不被误清", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const downUrl = `https://example.com/${randomUUID()}`;
  const otherUrl = `https://example.com/${randomUUID()}`;
  const plainUrl = `https://example.com/${randomUUID()}`;
  await push(server, "manual", [
    item({ title: "焦点话题 A", url: downUrl }),
    item({ title: "普通话题 B", url: otherUrl }),
    item({ title: "焦点话题 C", url: plainUrl }),
  ]);

  const downId = itemIdByUrl(server.dbPath, downUrl);
  withDb(server.dbPath, (db) => {
    db.prepare("INSERT INTO feedback (item_id, verdict) VALUES (?, 'down')").run(downId);
    // 其它阶段写下的原因，不该被本模块的重判清掉。
    db.prepare("UPDATE items SET rejection_reason = 'out_of_range' WHERE url = ?").run(otherUrl);
  });

  const created = await createRule(server, { kind: "block", matchType: "keyword", pattern: "焦点" });
  assert.equal(created.affected, 2);
  assert.deepEqual(await feedTitles(server), []);

  const deleted = await adminRules<{ ok: boolean; affected: number }>(server, "DELETE", `/block/${created.rule.id}`);
  assert.equal(deleted.body.affected, 2);

  // 点过 👎 的回到落选（disliked），没反馈的回到新料，out_of_range 保持原样。
  assert.equal(rejectionReason(server.dbPath, downUrl), "disliked");
  assert.equal(rejectionReason(server.dbPath, plainUrl), null);
  assert.equal(rejectionReason(server.dbPath, otherUrl), "out_of_range");
  assert.deepEqual(await feedTitles(server), ["焦点话题 C"]);
});

test("正则的长度和复杂度受限，重复规则被拒绝", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const rejected: Array<{ body: Record<string, unknown>; message: string }> = [
    { body: { kind: "block", matchType: "regex", pattern: "(" }, message: "正则表达式无效" },
    { body: { kind: "block", matchType: "regex", pattern: "a".repeat(501) }, message: "最长 500" },
    { body: { kind: "block", matchType: "regex", pattern: "(a+)+" }, message: "太复杂" },
    { body: { kind: "block", matchType: "regex", pattern: "(.*)*b" }, message: "太复杂" },
    { body: { kind: "block", matchType: "regex", pattern: "(.+)+" }, message: "太复杂" },
    { body: { kind: "other", matchType: "keyword", pattern: "x" }, message: "规则类型" },
    { body: { kind: "block", matchType: "title", pattern: "x" }, message: "匹配方式" },
    { body: { kind: "block", matchType: "keyword", pattern: "x", scope: "youtube" }, message: "生效范围" },
    { body: { kind: "block", matchType: "keyword", pattern: "x", enabled: "yes" }, message: "enabled" },
    { body: { kind: "block", matchType: "keyword", pattern: "   " }, message: "不能为空" },
  ];
  for (const { body, message } of rejected) {
    const response = await adminRules<{ error: string; message: string }>(server, "POST", "", body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.match(response.body.message, new RegExp(message));
  }

  // 明确上界的量词不拒绝。
  const bounded = await createRule(server, { kind: "block", matchType: "regex", pattern: "(ab){2,3}" });
  assert.equal(bounded.rule.pattern, "(ab){2,3}");

  await createRule(server, { kind: "block", matchType: "keyword", pattern: "Promo" });
  const duplicate = await adminRules<{ error: string }>(server, "POST", "", {
    kind: "block",
    matchType: "keyword",
    pattern: "promo",
  });
  assert.equal(duplicate.status, 409, "大小写不同的同一条关键词也算重复");
  assert.equal(duplicate.body.error, "duplicate_rule");

  const otherScope = await createRule(server, {
    kind: "block",
    matchType: "keyword",
    pattern: "promo",
    scope: "x",
  });
  assert.equal(otherScope.rule.scope, "x");

  const conflictingUpdate = await adminRules<{ error: string }>(
    server,
    "PATCH",
    `/block/${otherScope.rule.id}`,
    { pattern: "PROMO", scope: "all" },
  );
  assert.equal(conflictingUpdate.status, 409);

  const missingUpdate = await adminRules<{ error: string }>(server, "PATCH", "/block/99999", { enabled: false });
  assert.equal(missingUpdate.status, 404);
  const missingDelete = await adminRules<{ error: string }>(server, "DELETE", "/exception/99999");
  assert.equal(missingDelete.status, 404);
});

test("入库时判定新条目；内容更新后按新内容重判", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await createRule(server, { kind: "block", matchType: "keyword", pattern: "旧词" });
  const url = `https://example.com/${randomUUID()}`;
  await push(server, "bilibili", [item({ title: "旧词来了", url })]);
  assert.deepEqual(await feedTitles(server), []);

  const updated = await push(server, "bilibili", [item({ title: "换了个新标题", url })]);
  assert.equal(updated.updated, 1);
  assert.deepEqual(await feedTitles(server), ["换了个新标题"]);

  await push(server, "bilibili", [item({ title: "旧词又来了" })]);
  assert.deepEqual(await feedTitles(server), ["换了个新标题"]);
  assert.equal((await getRules(server)).block[0]!.hitCount, 1);
});

test("启动时发现规则指纹和上次不一致，会重新判定全库", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const url = `https://example.com/${randomUUID()}`;
  await push(server, "manual", [item({ title: "需要回看的内容", url })]);
  assert.deepEqual(await feedTitles(server), ["需要回看的内容"]);

  // 模拟停机期间直接改了库：只写规则，不经过接口，所以指纹没有更新。
  withDb(server.dbPath, (db) => {
    db.prepare("INSERT INTO block_rules (match_type, pattern, scope, enabled) VALUES ('keyword', '回看', 'all', 1)").run();
  });

  // createApp 就是服务启动路径：指纹不一致时先重判全库。
  const restartedDb = openDatabase(server.dbPath);
  try {
    createApp({ db: restartedDb, ingestToken: TOKEN });
  } finally {
    restartedDb.close();
  }

  assert.deepEqual(await feedTitles(server), []);
  assert.equal((await getRules(server)).block[0]!.hitCount, 1);
  const detail = await requestJson<{ item: { title: string } }>(`${server.baseUrl}/api/items/${itemIdByUrl(server.dbPath, url)}`);
  assert.equal(detail.status, 200);

  // 再删掉规则并重启，条目回到新料。
  withDb(server.dbPath, (db) => {
    db.prepare("DELETE FROM block_rules").run();
  });
  const secondDb = openDatabase(server.dbPath);
  try {
    createApp({ db: secondDb, ingestToken: TOKEN });
  } finally {
    secondDb.close();
  }
  assert.deepEqual(await feedTitles(server), ["需要回看的内容"]);
});
