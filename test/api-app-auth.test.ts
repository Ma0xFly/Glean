import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createSessionCookieValue, SESSION_TTL_MS, verifySessionCookieValue } from "../src/server/auth.ts";
import { startTestServer, type TestServer } from "./helpers.ts";

const PASSWORD = "api-app-password";
const INGEST_TOKEN = "api-app-ingest-token";

interface FeedPayload {
  items: { id: number; title: string; bookmarked: boolean; topicId: number | null }[];
  topics: { id: number; name: string }[];
}

function jsonPost(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

function formPost(password: string): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password }),
    redirect: "manual",
  };
}

async function loginToken(baseUrl: string): Promise<{ token: string; expiresAt: number }> {
  const response = await fetch(`${baseUrl}/api/auth/login`, jsonPost({ password: PASSWORD }));
  assert.equal(response.status, 200);
  return (await response.json()) as { token: string; expiresAt: number };
}

async function createTopic(server: TestServer, name: string): Promise<number> {
  const response = await fetch(`${server.baseUrl}/api/admin/topics`, jsonPost({ name }));
  assert.equal(response.status, 201);
  return ((await response.json()) as { id: number }).id;
}

async function createTag(server: TestServer, topicId: number, name: string): Promise<number> {
  const response = await fetch(`${server.baseUrl}/api/admin/tags`, jsonPost({ topicId, name }));
  assert.equal(response.status, 201);
  return ((await response.json()) as { id: number }).id;
}

test("POST /api/auth/login 口令正确返回 30 天会话令牌，口令错误或缺字段返回 401", async (t) => {
  const server = await startTestServer({ appPassword: PASSWORD });
  t.after(() => server.close());

  const before = Date.now();
  const response = await fetch(`${server.baseUrl}/api/auth/login`, jsonPost({ password: PASSWORD }));
  const after = Date.now();
  assert.equal(response.status, 200);
  const body = (await response.json()) as { token: string; expiresAt: number };
  assert.match(body.token, /^[1-9]\d*\.[0-9a-f]{64}$/);
  assert.equal(Number(body.token.split(".")[0]), body.expiresAt, "expiresAt 与令牌内过期时间一致");
  assert.ok(body.expiresAt >= before + SESSION_TTL_MS && body.expiresAt <= after + SESSION_TTL_MS);
  assert.equal(verifySessionCookieValue(PASSWORD, body.token), true);

  for (const payload of [{ password: "wrong-password" }, {}, { password: 42 }]) {
    const rejected = await fetch(`${server.baseUrl}/api/auth/login`, jsonPost(payload));
    assert.equal(rejected.status, 401);
    assert.deepEqual(await rejected.json(), { error: "unauthorized" });
  }

  const malformed = await fetch(`${server.baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
  });
  assert.equal(malformed.status, 401);
  assert.deepEqual(await malformed.json(), { error: "unauthorized" });
});

test("未配置 APP_PASSWORD 时 POST /api/auth/login 返回 token: null", async (t) => {
  const server = await startTestServer();
  t.after(() => server.close());

  const withBody = await fetch(`${server.baseUrl}/api/auth/login`, jsonPost({ password: "anything" }));
  assert.equal(withBody.status, 200);
  assert.deepEqual(await withBody.json(), { token: null });

  const withoutBody = await fetch(`${server.baseUrl}/api/auth/login`, { method: "POST" });
  assert.equal(withoutBody.status, 200);
  assert.deepEqual(await withoutBody.json(), { token: null });
});

test("配置 APP_PASSWORD 后 /api/feed 接受 Bearer 会话令牌，伪造/过期/缺失返回 401", async (t) => {
  const server = await startTestServer({ appPassword: PASSWORD, ingestToken: INGEST_TOKEN });
  t.after(() => server.close());

  const anonymous = await fetch(`${server.baseUrl}/api/feed`);
  assert.equal(anonymous.status, 401);
  assert.deepEqual(await anonymous.json(), { error: "unauthorized" });

  const { token } = await loginToken(server.baseUrl);
  const withBearer = await fetch(`${server.baseUrl}/api/feed`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(withBearer.status, 200);
  const feed = (await withBearer.json()) as FeedPayload;
  assert.ok(Array.isArray(feed.items));
  assert.ok(Array.isArray(feed.topics));

  const forgedChar = token.endsWith("0") ? "1" : "0";
  const forged = await fetch(`${server.baseUrl}/api/feed`, {
    headers: { Authorization: `Bearer ${token.slice(0, -1)}${forgedChar}` },
  });
  assert.equal(forged.status, 401);
  assert.deepEqual(await forged.json(), { error: "unauthorized" });

  const expiredToken = createSessionCookieValue(PASSWORD, Date.now() - SESSION_TTL_MS - 1);
  const expired = await fetch(`${server.baseUrl}/api/feed`, {
    headers: { Authorization: `Bearer ${expiredToken}` },
  });
  assert.equal(expired.status, 401);
  assert.deepEqual(await expired.json(), { error: "unauthorized" });

  // 回归：网页 Cookie 会话仍然可用。
  const formLogin = await fetch(`${server.baseUrl}/login`, formPost(PASSWORD));
  assert.equal(formLogin.status, 303);
  const cookie = (formLogin.headers.get("set-cookie") ?? "").split(";", 1)[0]!;
  const withCookie = await fetch(`${server.baseUrl}/api/feed`, { headers: { Cookie: cookie } });
  assert.equal(withCookie.status, 200);

  // 回归：/api/ingest 仍只认 INGEST_TOKEN，会话令牌不能替代入库令牌。
  const ingestBody = JSON.stringify({
    source: "x",
    items: [{ title: "鉴权回归条目", url: `https://example.com/${randomUUID()}` }],
  });
  const ingestWithSession = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: ingestBody,
  });
  assert.equal(ingestWithSession.status, 401);

  const ingestWithToken = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${INGEST_TOKEN}`, "Content-Type": "application/json" },
    body: ingestBody,
  });
  assert.equal(ingestWithToken.status, 200);
});

test("GET /api/feed?view=saved 只列收藏条目，取消收藏后移除，并支持主题、标签和搜索词筛选", async (t) => {
  const server = await startTestServer({ ingestToken: INGEST_TOKEN });
  t.after(() => server.close());

  const topicA = await createTopic(server, "主题 A");
  const tagA = await createTag(server, topicA, "标签 A");
  const topicB = await createTopic(server, "主题 B");
  const tagB = await createTag(server, topicB, "标签 B");

  const pushed = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${INGEST_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [
        {
          title: "收藏条目甲",
          url: `https://example.com/${randomUUID()}`,
          summary: "alpha 介绍",
          publishedAt: "2026-07-01T00:00:00Z",
          tagIds: [tagA],
        },
        {
          title: "收藏条目乙",
          url: `https://example.com/${randomUUID()}`,
          summary: "beta 介绍",
          publishedAt: "2026-07-02T00:00:00Z",
          tagIds: [tagB],
        },
        {
          title: "未收藏条目丙",
          url: `https://example.com/${randomUUID()}`,
          summary: "alpha 介绍",
          publishedAt: "2026-07-03T00:00:00Z",
          tagIds: [tagA],
        },
      ],
    }),
  });
  assert.equal(pushed.status, 200);
  const results = ((await pushed.json()) as { results: { id: number | null }[] }).results;
  const [savedA, savedB, unsavedC] = results.map((entry) => entry.id!);
  assert.ok(savedA && savedB && unsavedC);

  for (const id of [savedA, savedB]) {
    const bookmarked = await fetch(`${server.baseUrl}/api/items/${id}/bookmark`, { method: "POST" });
    assert.equal(bookmarked.status, 200);
    assert.deepEqual(await bookmarked.json(), { itemId: id, bookmarked: true });
  }

  const response = await fetch(`${server.baseUrl}/api/feed?view=saved`);
  assert.equal(response.status, 200);
  const saved = (await response.json()) as FeedPayload;
  const savedIds = saved.items.map((entry) => entry.id).sort((a, b) => a - b);
  assert.deepEqual(savedIds, [savedA, savedB].sort((a, b) => a - b));
  assert.ok(saved.items.every((entry) => entry.bookmarked));
  assert.ok(!saved.items.some((entry) => entry.id === unsavedC));
  assert.deepEqual(
    saved.topics.map((topic) => topic.id),
    [topicA, topicB],
  );

  const byTopic = (await (
    await fetch(`${server.baseUrl}/api/feed?view=saved&topicId=${topicA}`)
  ).json()) as FeedPayload;
  assert.deepEqual(
    byTopic.items.map((entry) => entry.id),
    [savedA],
  );

  const byTag = (await (
    await fetch(`${server.baseUrl}/api/feed?view=saved&tagId=${tagB}`)
  ).json()) as FeedPayload;
  assert.deepEqual(
    byTag.items.map((entry) => entry.id),
    [savedB],
  );

  const byQuery = (await (
    await fetch(`${server.baseUrl}/api/feed?view=saved&q=beta`)
  ).json()) as FeedPayload;
  assert.deepEqual(
    byQuery.items.map((entry) => entry.id),
    [savedB],
  );

  const combined = (await (
    await fetch(`${server.baseUrl}/api/feed?view=saved&topicId=${topicA}&q=beta`)
  ).json()) as FeedPayload;
  assert.deepEqual(combined.items, []);

  const unbookmarked = await fetch(`${server.baseUrl}/api/items/${savedA}/bookmark`, { method: "POST" });
  assert.equal(unbookmarked.status, 200);
  assert.deepEqual(await unbookmarked.json(), { itemId: savedA, bookmarked: false });

  const after = (await (await fetch(`${server.baseUrl}/api/feed?view=saved`)).json()) as FeedPayload;
  assert.deepEqual(
    after.items.map((entry) => entry.id),
    [savedB],
  );
});
