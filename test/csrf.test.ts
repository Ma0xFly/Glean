import assert from "node:assert/strict";
import test from "node:test";
import { startTestServer } from "./helpers.ts";

const SITE_HEADERS = ["same-origin", "none"] as const;

function withSite(site: string | undefined, contentType: string): HeadersInit {
  return {
    "Content-Type": contentType,
    ...(site === undefined ? {} : { "Sec-Fetch-Site": site }),
  };
}

test("带表单体的跨站提交被拒绝，同站或不带的照常处理", async (t) => {
  const pageHits: string[] = [];
  const server = await startTestServer({
    web: async (request) => {
      pageHits.push(new URL(request.url).pathname);
      return new Response("page ok");
    },
  });
  t.after(() => server.close());

  const form = new URLSearchParams({ intent: "topic.create", name: "主题" });
  for (const path of ["/admin/config", "/admin/rules", "/submit", "/items/1"]) {
    const rejected = await fetch(`${server.baseUrl}${path}`, {
      method: "POST",
      headers: withSite("cross-site", "application/x-www-form-urlencoded"),
      body: form,
    });
    assert.equal(rejected.status, 403, `${path} 的跨站表提交应被拒绝`);
    assert.equal((await rejected.json() as { error: string }).error, "cross_site_request");
  }
  assert.deepEqual(pageHits, []);

  for (const site of [undefined, ...SITE_HEADERS]) {
    const accepted = await fetch(`${server.baseUrl}/submit`, {
      method: "POST",
      headers: withSite(site, "application/x-www-form-urlencoded"),
      body: form,
    });
    assert.equal(accepted.status, 200, `Sec-Fetch-Site=${site ?? "缺省"} 的表单提交应照常处理`);
  }
  assert.deepEqual(pageHits, ["/submit", "/submit", "/submit"]);

  // 读请求不拦，浏览器跨站打开本站页面仍然正常。
  const read = await fetch(`${server.baseUrl}/submit`, { headers: { "Sec-Fetch-Site": "cross-site" } });
  assert.equal(read.status, 200);
  assert.deepEqual(pageHits, ["/submit", "/submit", "/submit", "/submit"]);
});

test("带跨站头的接口写请求被拒绝且不写库，同站或读取照常", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const crossSite = await fetch(`${server.baseUrl}/api/manual-items`, {
    method: "POST",
    headers: withSite("cross-site", "application/json"),
    body: JSON.stringify({ url: "https://example.com/cross-site", title: "不应入库" }),
  });
  assert.equal(crossSite.status, 403);
  assert.equal((await crossSite.json() as { error: string }).error, "cross_site_request");

  const feedAfterRejection = await fetch(`${server.baseUrl}/api/feed`);
  assert.equal(feedAfterRejection.status, 200);
  assert.deepEqual((await feedAfterRejection.json() as { items: unknown[] }).items, []);

  for (const [index, site] of [undefined, ...SITE_HEADERS].entries()) {
    const accepted = await fetch(`${server.baseUrl}/api/manual-items`, {
      method: "POST",
      headers: withSite(site, "application/json"),
      body: JSON.stringify({ url: `https://example.com/allowed-${index}`, title: `条目 ${index}` }),
    });
    assert.equal(accepted.status, 201, `Sec-Fetch-Site=${site ?? "缺省"} 的接口请求应照常处理`);
  }

  const crossSiteRead = await fetch(`${server.baseUrl}/api/feed`, { headers: { "Sec-Fetch-Site": "cross-site" } });
  assert.equal(crossSiteRead.status, 200);
  const feed = (await crossSiteRead.json()) as { items: unknown[] };
  assert.equal(feed.items.length, 3);
});
