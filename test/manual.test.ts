import assert from "node:assert/strict";
import test from "node:test";
import { startTestServer, type TestServer } from "./helpers.ts";

interface ManualResult {
  status: number;
  body: Record<string, unknown>;
}

interface FeedItemPayload {
  id: number;
  source: string;
  title: string;
  url: string;
  engagement: Record<string, unknown> | null;
}

interface FeedPayload {
  items: FeedItemPayload[];
}

async function postManual(server: TestServer, payload: unknown): Promise<ManualResult> {
  const response = await fetch(`${server.baseUrl}/api/manual-items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function feed(server: TestServer): Promise<FeedItemPayload[]> {
  const response = await fetch(`${server.baseUrl}/api/feed`);
  assert.equal(response.status, 200);
  return ((await response.json()) as FeedPayload).items;
}

test("手动添加：201，以手动添加入库并出现在情报里，没有互动数据", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const response = await postManual(server, {
    url: "https://example.com/manual-note?utm_source=share#section",
    title: "  手动收藏的文章  ",
  });

  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(typeof response.body.id, "number");
  assert.equal(response.body.id, response.body.itemId);

  const items = await feed(server);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.source, "manual");
  assert.equal(items[0]!.title, "手动收藏的文章");
  assert.equal(items[0]!.engagement, null);
  assert.equal("collectionMethod" in items[0]!, false, "列表不返回采集方式");

  const detailResponse = await fetch(`${server.baseUrl}/api/items/${items[0]!.id}`);
  assert.equal(detailResponse.status, 200);
  const detail = (await detailResponse.json()) as { item: { collectionMethod: string } };
  assert.equal(detail.item.collectionMethod, "manual");
});

test("不填标题时使用原始网址作为标题", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const url = "https://example.com/no-title";
  const response = await postManual(server, { url, title: "   " });
  assert.equal(response.status, 201, JSON.stringify(response.body));

  const items = await feed(server);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.title, url);
});

test("非法网址返回 400 invalid_url，且不入库", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  for (const url of ["不是网址", "ftp://example.com/file", "javascript:alert(1)", ""]) {
    const response = await postManual(server, { url, title: "标题" });
    assert.equal(response.status, 400, `网址 ${JSON.stringify(url)} 应该被拒绝`);
    assert.equal(response.body.error, "invalid_url");
    assert.equal(typeof response.body.message, "string");
  }

  assert.equal((await feed(server)).length, 0);
});

test("重复网址返回 409 duplicate，库里只有一条", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const first = await postManual(server, {
    url: "https://Example.com/Note/?utm_source=share",
    title: "第一次",
  });
  assert.equal(first.status, 201, JSON.stringify(first.body));

  // 归一化会去掉锚点、追踪参数，并统一大小写主机和路径末尾斜杠：应认成同一个网址。
  const second = await postManual(server, {
    url: "https://example.com/Note#fragment",
    title: "第二次",
  });
  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.equal(second.body.error, "duplicate");
  assert.equal(second.body.itemId, first.body.itemId);
  assert.equal(typeof second.body.message, "string");

  const items = await feed(server);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.title, "第一次");
});

test("手动添加也遵守屏蔽规则", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const ruleResponse = await fetch(`${server.baseUrl}/api/admin/rules`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "block", matchType: "keyword", pattern: "屏蔽我" }),
  });
  assert.equal(ruleResponse.status, 201);

  const response = await postManual(server, { url: "https://example.com/blocked", title: "请屏蔽我" });
  assert.equal(response.status, 201, JSON.stringify(response.body));

  // 条目照常入库，但不应出现在情报里。
  assert.equal((await feed(server)).length, 0);
  const detail = await fetch(`${server.baseUrl}/api/items/${response.body.id}`);
  assert.equal(detail.status, 200);
});
