import assert from "node:assert/strict";
import test from "node:test";
import { startTestServer } from "./helpers.ts";

const postIngest = (baseUrl: string, authorization?: string, path = "/api/ingest") =>
  fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: authorization === undefined ? {} : { Authorization: authorization },
  });

test("未配置 INGEST_TOKEN 时一律拒绝", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const response = await postIngest(server.baseUrl, "Bearer any-token");

  assert.equal(response.status, 401);
});

test("缺少令牌、令牌错误时拒绝，令牌正确时通过校验", async (t) => {
  const server = await startTestServer({ ingestToken: "correct-token" });
  t.after(() => server.close());

  const missing = await postIngest(server.baseUrl);
  assert.equal(missing.status, 401);

  const empty = await postIngest(server.baseUrl, "Bearer ");
  assert.equal(empty.status, 401);

  const wrong = await postIngest(server.baseUrl, "Bearer wrong-token");
  assert.equal(wrong.status, 401);

  const accepted = await postIngest(server.baseUrl, "Bearer correct-token");
  assert.notEqual(accepted.status, 401);
});

test("令牌中间件覆盖 /api/ingest/ 下的全部路径", async (t) => {
  const server = await startTestServer({ ingestToken: "correct-token" });
  t.after(() => server.close());

  const missing = await postIngest(server.baseUrl, undefined, "/api/ingest/failure");
  assert.equal(missing.status, 401);

  const accepted = await postIngest(server.baseUrl, "Bearer correct-token", "/api/ingest/failure");
  assert.notEqual(accepted.status, 401);
});
