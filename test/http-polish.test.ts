import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import type { WebHandler } from "../src/server/request.ts";
import { startTestServer, withDb, type StartTestServerOptions, type TestServer } from "./helpers.ts";

const PASSWORD = "http-polish-password";
const INGEST_TOKEN = "http-polish-ingest-token";

type After = { after(fn: () => unknown): void };

const encoder = new TextEncoder();

const web: WebHandler = async (request) => {
  const { pathname } = new URL(request.url);
  if (pathname === "/page") {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("<!doctype html><html><body><h1>HTTP Polish</h1>"));
        controller.enqueue(encoder.encode("<p>第二块 中文正文</p></body></html>"));
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (pathname === "/vary-page") {
    const body = "<!doctype html><html><body>vary</body></html>";
    return new Response(body, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-length": String(Buffer.byteLength(body)),
        vary: "Origin",
      },
    });
  }
  if (pathname === "/worth.data") {
    return new Response(JSON.stringify({ ok: true, view: "worth" }), {
      headers: { "content-type": "text/x-script" },
    });
  }
  if (pathname === "/empty") {
    return new Response("", { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (pathname === "/already-encoded") {
    return new Response("<html>already</html>", {
      headers: { "content-type": "text/html; charset=utf-8", "content-encoding": "br" },
    });
  }
  return new Response("not found", { status: 404 });
};

async function serverWithWeb(
  t: After,
  options: Omit<StartTestServerOptions, "web"> = {},
): Promise<TestServer> {
  const server = await startTestServer({
    ingestToken: INGEST_TOKEN,
    appPassword: PASSWORD,
    web,
    ...options,
  });
  t.after(() => server.close());
  return server;
}

async function loginCookie(server: TestServer): Promise<string> {
  const response = await fetch(`${server.baseUrl}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: PASSWORD }),
    redirect: "manual",
  });
  assert.equal(response.status, 303);
  const setCookie = response.headers.get("set-cookie");
  assert.ok(setCookie);
  return setCookie.split(";", 1)[0]!;
}

async function ingestItem(server: TestServer, title: string): Promise<number> {
  const response = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${INGEST_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      source: "bilibili",
      items: [{ title, url: `https://example.com/${randomUUID()}` }],
    }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { results: { id: number | null }[] };
  const id = body.results[0]?.id;
  assert.equal(typeof id, "number");
  return id!;
}

interface RawResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

function rawRequest(
  server: TestServer,
  pathWithQuery: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<RawResult> {
  const { promise, resolve, reject } = Promise.withResolvers<RawResult>();
  const url = new URL(pathWithQuery, server.baseUrl);
  const req = httpRequest(
    url,
    { method: init.method ?? "GET", headers: { connection: "close", ...init.headers } },
    (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
    },
  );
  req.on("error", reject);
  if (init.body !== undefined) req.write(init.body);
  req.end();
  return promise;
}

function header(headers: IncomingHttpHeaders, name: string): string | null {
  const value = headers[name.toLowerCase()];
  if (value === undefined) return null;
  return Array.isArray(value) ? value.join(", ") : value;
}

test("gzip：JSON 与流式 HTML 压缩、解压一致，无 gzip 客户端不压，Vary 合并不重复", async (t) => {
  const server = await serverWithWeb(t);
  const cookie = await loginCookie(server);
  const itemId = await ingestItem(server, "gzip JSON 条目");

  const gzippedFeed = await rawRequest(server, "/api/feed?view=fresh", {
    headers: { cookie, "accept-encoding": "gzip" },
  });
  assert.equal(gzippedFeed.status, 200);
  assert.equal(header(gzippedFeed.headers, "content-encoding"), "gzip");
  assert.ok((header(gzippedFeed.headers, "vary") ?? "").toLowerCase().includes("accept-encoding"));
  assert.equal(header(gzippedFeed.headers, "content-length"), null);
  const decodedFeed = gunzipSync(gzippedFeed.body);
  const feedJson = JSON.parse(decodedFeed.toString()) as { items: { id: number }[] };
  assert.ok(feedJson.items.some((item) => item.id === itemId));

  const plainFeed = await rawRequest(server, "/api/feed?view=fresh", { headers: { cookie } });
  assert.equal(plainFeed.status, 200);
  assert.equal(header(plainFeed.headers, "content-encoding"), null);
  assert.ok((header(plainFeed.headers, "vary") ?? "").toLowerCase().includes("accept-encoding"));
  assert.ok(plainFeed.body.equals(decodedFeed));

  const refusedFeed = await rawRequest(server, "/api/feed?view=fresh", {
    headers: { cookie, "accept-encoding": "gzip;q=0" },
  });
  assert.equal(refusedFeed.status, 200);
  assert.equal(header(refusedFeed.headers, "content-encoding"), null);

  const gzippedHtml = await rawRequest(server, "/page", {
    headers: { cookie, "accept-encoding": "gzip" },
  });
  assert.equal(gzippedHtml.status, 200);
  assert.equal(header(gzippedHtml.headers, "content-encoding"), "gzip");
  assert.equal(header(gzippedHtml.headers, "content-length"), null);
  assert.ok((header(gzippedHtml.headers, "vary") ?? "").toLowerCase().includes("accept-encoding"));
  const html = gunzipSync(gzippedHtml.body).toString();
  assert.ok(html.includes("<html"));
  assert.ok(html.includes("中文正文"));

  const plainHtml = await rawRequest(server, "/page", { headers: { cookie } });
  assert.equal(header(plainHtml.headers, "content-encoding"), null);
  assert.ok((header(plainHtml.headers, "vary") ?? "").toLowerCase().includes("accept-encoding"));
  assert.ok(plainHtml.body.toString().includes("<html"));

  const varied = await rawRequest(server, "/vary-page", {
    headers: { cookie, "accept-encoding": "gzip" },
  });
  assert.equal(varied.status, 200);
  assert.equal(header(varied.headers, "content-encoding"), "gzip");
  assert.equal(header(varied.headers, "content-length"), null);
  const varyTokens = (header(varied.headers, "vary") ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase());
  assert.ok(varyTokens.includes("origin"));
  assert.equal(varyTokens.filter((token) => token === "accept-encoding").length, 1);

  const already = await rawRequest(server, "/already-encoded", {
    headers: { cookie, "accept-encoding": "gzip" },
  });
  assert.equal(header(already.headers, "content-encoding"), "br");
  assert.equal(already.body.toString(), "<html>already</html>");

  const empty = await rawRequest(server, "/empty", {
    headers: { cookie, "accept-encoding": "gzip" },
  });
  assert.equal(empty.status, 200);
  assert.equal(header(empty.headers, "content-encoding"), null);
  assert.equal(empty.body.length, 0);
});

test("静态资源缓存头与 ETag：assets immutable、icons/favicon 一天", async (t) => {
  const staticRoot = mkdtempSync(path.join(tmpdir(), "glean-static-"));
  t.after(() => rmSync(staticRoot, { recursive: true, force: true }));
  mkdirSync(path.join(staticRoot, "assets"));
  mkdirSync(path.join(staticRoot, "icons"));
  writeFileSync(path.join(staticRoot, "assets", "app-abc123.js"), "console.log('asset');\n".repeat(200));
  writeFileSync(path.join(staticRoot, "favicon.ico"), Buffer.from([0, 0, 1, 0, 1, 0]));
  writeFileSync(path.join(staticRoot, "icons", "icon-128.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const server = await serverWithWeb(t, { staticRoot });

  const asset = await rawRequest(server, "/assets/app-abc123.js", {
    headers: { "accept-encoding": "gzip" },
  });
  assert.equal(asset.status, 200);
  assert.equal(header(asset.headers, "cache-control"), "public, max-age=31536000, immutable");
  const assetEtag = header(asset.headers, "etag");
  assert.match(assetEtag ?? "", /^W\/".+"$/);
  assert.equal(header(asset.headers, "content-encoding"), "gzip");
  assert.equal(header(asset.headers, "content-length"), null);
  assert.ok(gunzipSync(asset.body).toString().includes("console.log"));

  const asset304 = await rawRequest(server, "/assets/app-abc123.js", {
    headers: { "if-none-match": assetEtag! },
  });
  assert.equal(asset304.status, 304);
  assert.equal(asset304.body.length, 0);
  assert.equal(header(asset304.headers, "cache-control"), "public, max-age=31536000, immutable");
  assert.match(header(asset304.headers, "etag") ?? "", /^W\/".+"$/);
  assert.ok((header(asset304.headers, "vary") ?? "").toLowerCase().includes("accept-encoding"));

  const assetRange = await rawRequest(server, "/assets/app-abc123.js", {
    headers: { range: "bytes=0-9" },
  });
  assert.equal(assetRange.status, 206);
  assert.equal(assetRange.body.length, 10);
  assert.equal(header(assetRange.headers, "cache-control"), "public, max-age=31536000, immutable");
  assert.equal(header(assetRange.headers, "etag"), assetEtag);

  const favicon = await rawRequest(server, "/favicon.ico", {
    headers: { "accept-encoding": "gzip" },
  });
  assert.equal(favicon.status, 200);
  assert.equal(header(favicon.headers, "cache-control"), "public, max-age=86400");
  assert.match(header(favicon.headers, "etag") ?? "", /^W\/".+"$/);
  assert.equal(header(favicon.headers, "content-encoding"), null);

  const icon = await rawRequest(server, "/icons/icon-128.png");
  assert.equal(icon.status, 200);
  assert.equal(header(icon.headers, "cache-control"), "public, max-age=86400");
  assert.match(header(icon.headers, "etag") ?? "", /^W\/".+"$/);
});

test("ETag / 304：页面、.data、feed、item 命中返回空 body，数据变化后 ETag 变化", async (t) => {
  const server = await serverWithWeb(t);
  const cookie = await loginCookie(server);
  const itemId = await ingestItem(server, "ETag 原始标题");

  const feed1 = await rawRequest(server, "/api/feed?view=fresh", { headers: { cookie } });
  assert.equal(feed1.status, 200);
  const feedEtag = header(feed1.headers, "etag");
  assert.match(feedEtag ?? "", /^W\/".+"$/);
  assert.equal(header(feed1.headers, "cache-control"), "private, no-cache");

  const feed304 = await rawRequest(server, "/api/feed?view=fresh", {
    headers: { cookie, "if-none-match": feedEtag!, "accept-encoding": "gzip" },
  });
  assert.equal(feed304.status, 304);
  assert.equal(feed304.body.length, 0);
  assert.equal(header(feed304.headers, "content-encoding"), null);
  assert.equal(header(feed304.headers, "etag"), feedEtag);
  assert.equal(header(feed304.headers, "cache-control"), "private, no-cache");
  assert.ok((header(feed304.headers, "vary") ?? "").toLowerCase().includes("accept-encoding"));

  const item1 = await rawRequest(server, `/api/items/${itemId}`, { headers: { cookie } });
  assert.equal(item1.status, 200);
  const itemEtag = header(item1.headers, "etag");
  assert.match(itemEtag ?? "", /^W\/".+"$/);
  assert.equal(header(item1.headers, "cache-control"), "private, no-cache");
  const item304 = await rawRequest(server, `/api/items/${itemId}`, {
    headers: { cookie, "if-none-match": itemEtag! },
  });
  assert.equal(item304.status, 304);
  assert.equal(item304.body.length, 0);

  const data1 = await rawRequest(server, "/worth.data", {
    headers: { cookie, "accept-encoding": "gzip" },
  });
  assert.equal(data1.status, 200);
  assert.equal(header(data1.headers, "content-encoding"), "gzip");
  assert.equal(header(data1.headers, "cache-control"), "private, no-cache");
  assert.ok(gunzipSync(data1.body).toString().includes("worth"));
  const dataEtag = header(data1.headers, "etag");
  assert.match(dataEtag ?? "", /^W\/".+"$/);
  const data304 = await rawRequest(server, "/worth.data", {
    headers: { cookie, "if-none-match": dataEtag! },
  });
  assert.equal(data304.status, 304);
  assert.equal(data304.body.length, 0);

  const html1 = await rawRequest(server, "/page", { headers: { cookie } });
  assert.equal(html1.status, 200);
  const htmlEtag = header(html1.headers, "etag");
  assert.match(htmlEtag ?? "", /^W\/".+"$/);
  assert.equal(header(html1.headers, "cache-control"), "private, no-cache");
  const html304 = await rawRequest(server, "/page", {
    headers: { cookie, "if-none-match": htmlEtag! },
  });
  assert.equal(html304.status, 304);
  assert.equal(html304.body.length, 0);

  withDb(server, (db) => {
    db.prepare("UPDATE items SET title = ? WHERE id = ?").run("ETag 改过的标题", itemId);
  });
  const feed2 = await rawRequest(server, "/api/feed?view=fresh", {
    headers: { cookie, "if-none-match": feedEtag! },
  });
  assert.equal(feed2.status, 200);
  assert.notEqual(header(feed2.headers, "etag"), feedEtag);
  assert.ok(feed2.body.toString().includes("ETag 改过的标题"));
});

test("302、登录页、非 GET、未登录接口都 no-store，401 不被压缩", async (t) => {
  const server = await serverWithWeb(t);

  const anonymousHome = await rawRequest(server, "/");
  assert.equal(anonymousHome.status, 302);
  assert.equal(header(anonymousHome.headers, "location"), "/login");
  assert.equal(header(anonymousHome.headers, "cache-control"), "no-store");

  const anonymousFeed = await rawRequest(server, "/api/feed?view=fresh", {
    headers: { "accept-encoding": "gzip" },
  });
  assert.equal(anonymousFeed.status, 401);
  assert.equal(header(anonymousFeed.headers, "cache-control"), "no-store");
  assert.equal(header(anonymousFeed.headers, "content-encoding"), null);
  assert.deepEqual(JSON.parse(anonymousFeed.body.toString()), { error: "unauthorized" });

  const loginPage = await rawRequest(server, "/login");
  assert.equal(loginPage.status, 200);
  assert.equal(header(loginPage.headers, "cache-control"), "no-store");
  assert.equal(header(loginPage.headers, "etag"), null);

  const loginPost = await rawRequest(server, "/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: PASSWORD }).toString(),
  });
  assert.equal(loginPost.status, 303);
  assert.equal(header(loginPost.headers, "cache-control"), "no-store");

  const ingestPost = await rawRequest(server, "/api/ingest", {
    method: "POST",
    headers: {
      authorization: `Bearer ${INGEST_TOKEN}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      source: "bilibili",
      items: [{ title: "no-store 条目", url: "https://example.com/no-store" }],
    }),
  });
  assert.equal(ingestPost.status, 200);
  assert.equal(header(ingestPost.headers, "cache-control"), "no-store");
});
