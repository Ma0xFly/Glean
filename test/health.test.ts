import assert from "node:assert/strict";
import test from "node:test";
import { startTestServer } from "./helpers.ts";

test("GET /health 在数据库可用时返回成功", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const response = await fetch(`${server.baseUrl}/health`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok", database: true });
});
