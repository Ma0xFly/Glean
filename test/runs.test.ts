import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { startTestServer, type TestServer } from "./helpers.ts";

const TOKEN = "runs-test-token";

interface RunPayload {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  receivedCount: number;
  insertedCount: number;
  error: string | null;
}

interface RunsPayload {
  runs: { source: string; run: RunPayload | null }[];
}

async function getRuns(server: TestServer): Promise<RunsPayload> {
  const response = await fetch(`${server.baseUrl}/api/collection-runs`);
  assert.equal(response.status, 200);
  return (await response.json()) as RunsPayload;
}

async function push(server: TestServer, source: string, items: Record<string, unknown>[]): Promise<void> {
  const response = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source, items }),
  });
  assert.equal(response.status, 200);
}

async function postFailure(server: TestServer, source: string, error: string): Promise<void> {
  const response = await fetch(`${server.baseUrl}/api/ingest/failure`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source, error }),
  });
  assert.equal(response.status, 200);
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: "标题", url: `https://example.com/${randomUUID()}`, ...overrides };
}

test("没有任何采集记录时四个信源都列出，run 为 null", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const { runs } = await getRuns(server);
  assert.deepEqual(
    runs.map((entry) => entry.source),
    ["bilibili", "x", "wechat", "manual"],
  );
  for (const entry of runs) assert.equal(entry.run, null);
});

test("入库推送后显示成功记录，每个信源只取最新一轮", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await push(server, "bilibili", [item(), item()]);
  let { runs } = await getRuns(server);
  const first = runs.find((entry) => entry.source === "bilibili")!.run;
  assert.ok(first);
  assert.equal(first.status, "succeeded");
  assert.equal(first.receivedCount, 2);
  assert.equal(first.insertedCount, 2);
  assert.equal(first.error, null);
  assert.match(first.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(first.finishedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);

  // 同一信源再推一轮：运行状态只显示最近一条，不能把旧记录也列出来。
  await push(server, "bilibili", [item()]);
  ({ runs } = await getRuns(server));
  assert.equal(runs.length, 4);
  const latest = runs.find((entry) => entry.source === "bilibili")!.run;
  assert.ok(latest);
  assert.ok(latest.id > first.id);
  assert.equal(latest.receivedCount, 1);
  assert.equal(latest.insertedCount, 1);
  assert.equal(runs.filter((entry) => entry.source === "bilibili").length, 1);
});

test("失败上报后显示失败记录和错误信息", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  await postFailure(server, "x", "登录状态失效");

  const { runs } = await getRuns(server);
  const x = runs.find((entry) => entry.source === "x")!.run;
  assert.ok(x);
  assert.equal(x.status, "failed");
  assert.equal(x.error, "登录状态失效");
  assert.equal(x.receivedCount, 0);
  assert.equal(x.insertedCount, 0);
  assert.equal(typeof x.id, "number");
});

test("手动添加不写采集运行记录", async (t) => {
  const server = await startTestServer({ ingestToken: TOKEN });
  t.after(() => server.close());

  const response = await fetch(`${server.baseUrl}/api/manual-items`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://example.com/manual-run-check" }),
  });
  assert.equal(response.status, 201);

  const { runs } = await getRuns(server);
  assert.equal(runs.find((entry) => entry.source === "manual")!.run, null);
});
