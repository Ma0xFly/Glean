import assert from "node:assert/strict";
import test from "node:test";
import { createSessionCookieValue, SESSION_TTL_MS, verifySessionCookieValue } from "../src/server/auth.ts";
import { startTestServer } from "./helpers.ts";

const PASSWORD = "correct-horse";
const INGEST_TOKEN = "auth-test-ingest-token";

const webOk = async () => new Response("page ok");

function formPost(password: string): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password }),
    redirect: "manual",
  };
}

test("未配置 APP_PASSWORD 时页面和接口保持公开", async (t) => {
  const server = await startTestServer({ web: webOk });
  t.after(() => server.close());

  const home = await fetch(`${server.baseUrl}/`);
  assert.equal(home.status, 200);

  const feed = await fetch(`${server.baseUrl}/api/feed`);
  assert.equal(feed.status, 200);

  const login = await fetch(`${server.baseUrl}/login`, { redirect: "manual" });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get("location"), "/");
});

test("配置 APP_PASSWORD 后登录、会话 Cookie 和页面保护生效", async (t) => {
  const server = await startTestServer({ appPassword: PASSWORD, web: webOk });
  t.after(() => server.close());

  const anonymousHome = await fetch(`${server.baseUrl}/`, { redirect: "manual" });
  assert.equal(anonymousHome.status, 302);
  assert.equal(anonymousHome.headers.get("location"), "/login");

  const loginPage = await fetch(`${server.baseUrl}/login`);
  assert.equal(loginPage.status, 200);
  const loginHtml = await loginPage.text();
  assert.ok(loginHtml.includes("<form"));
  assert.ok(loginHtml.includes('action="/login"'));
  assert.ok(loginHtml.includes('name="password"'));
  assert.ok(loginHtml.includes("Glean"));
  assert.ok(loginHtml.includes("输入口令"));

  const wrong = await fetch(`${server.baseUrl}/login`, formPost("wrong-password"));
  assert.equal(wrong.status, 401);
  assert.ok((await wrong.text()).includes("口令不对"));

  const login = await fetch(`${server.baseUrl}/login`, formPost(PASSWORD));
  assert.equal(login.status, 303);
  assert.equal(login.headers.get("location"), "/");
  const setCookie = login.headers.get("set-cookie") ?? "";
  assert.ok(setCookie.includes("glean_session="));
  assert.ok(setCookie.includes("HttpOnly"));
  assert.ok(setCookie.includes("SameSite=Lax"));
  assert.ok(setCookie.includes("Path=/"));
  assert.ok(setCookie.includes("Max-Age=2592000"));
  assert.ok(!/;\s*Secure(?:;|$)/i.test(setCookie), "本机部署不要求 HTTPS，Cookie 不带 Secure");
  const cookie = setCookie.split(";", 1)[0]!;

  const home = await fetch(`${server.baseUrl}/`, { headers: { Cookie: cookie } });
  assert.equal(home.status, 200);

  const loginAgain = await fetch(`${server.baseUrl}/login`, {
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  assert.equal(loginAgain.status, 302);
  assert.equal(loginAgain.headers.get("location"), "/");

  const validValue = cookie.slice("glean_session=".length);
  const forgedChar = validValue.endsWith("0") ? "1" : "0";
  const forgedCookie = `glean_session=${validValue.slice(0, -1)}${forgedChar}`;
  const forged = await fetch(`${server.baseUrl}/`, {
    headers: { Cookie: forgedCookie },
    redirect: "manual",
  });
  assert.equal(forged.status, 302);
  assert.equal(forged.headers.get("location"), "/login");

  const expiredValue = createSessionCookieValue(PASSWORD, Date.now() - SESSION_TTL_MS - 1);
  const expired = await fetch(`${server.baseUrl}/`, {
    headers: { Cookie: `glean_session=${expiredValue}` },
    redirect: "manual",
  });
  assert.equal(expired.status, 302);
  assert.equal(expired.headers.get("location"), "/login");

  const logout = await fetch(`${server.baseUrl}/logout`, {
    method: "POST",
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  assert.equal(logout.status, 303);
  assert.equal(logout.headers.get("location"), "/login");
  const cleared = logout.headers.get("set-cookie") ?? "";
  assert.ok(cleared.includes("glean_session=;"));
  assert.ok(cleared.includes("Max-Age=0"));
  assert.ok(cleared.includes("Path=/"));
});

test("配置 APP_PASSWORD 后接口要求会话 Cookie 或入库令牌", async (t) => {
  const server = await startTestServer({
    ingestToken: INGEST_TOKEN,
    appPassword: PASSWORD,
    web: webOk,
  });
  t.after(() => server.close());

  const anonymousFeed = await fetch(`${server.baseUrl}/api/feed`);
  assert.equal(anonymousFeed.status, 401);
  assert.deepEqual(await anonymousFeed.json(), { error: "unauthorized" });

  const login = await fetch(`${server.baseUrl}/login`, formPost(PASSWORD));
  assert.equal(login.status, 303);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";", 1)[0]!;

  const feedWithCookie = await fetch(`${server.baseUrl}/api/feed`, { headers: { Cookie: cookie } });
  assert.equal(feedWithCookie.status, 200);

  const forgedFeed = await fetch(`${server.baseUrl}/api/feed`, {
    headers: { Cookie: "glean_session=forged.value" },
  });
  assert.equal(forgedFeed.status, 401);

  const health = await fetch(`${server.baseUrl}/health`);
  assert.equal(health.status, 200);

  const adminWithToken = await fetch(`${server.baseUrl}/api/admin/topics`, {
    headers: { Authorization: `Bearer ${INGEST_TOKEN}` },
  });
  assert.equal(adminWithToken.status, 200);

  const adminAnonymous = await fetch(`${server.baseUrl}/api/admin/topics`);
  assert.equal(adminAnonymous.status, 401);

  const ingest = await fetch(`${server.baseUrl}/api/ingest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${INGEST_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "bilibili",
      items: [{ title: "鉴权测试条目", url: "https://example.com/auth-test" }],
    }),
  });
  assert.equal(ingest.status, 200);
  const ingestBody = (await ingest.json()) as { inserted: number };
  assert.equal(ingestBody.inserted, 1);
});

test("会话 Cookie 值校验拒绝伪造、格式错误和过期值", () => {
  const now = 1_700_000_000_000;
  const value = createSessionCookieValue(PASSWORD, now);

  assert.equal(verifySessionCookieValue(PASSWORD, value, now), true);
  assert.equal(verifySessionCookieValue(PASSWORD, value, now + SESSION_TTL_MS - 1), true);
  assert.equal(verifySessionCookieValue(PASSWORD, value, now + SESSION_TTL_MS), false);
  assert.equal(verifySessionCookieValue("other-password", value, now), false);
  assert.equal(verifySessionCookieValue(PASSWORD, `${now + SESSION_TTL_MS}.${"0".repeat(64)}`, now), false);
  assert.equal(verifySessionCookieValue(PASSWORD, "garbage", now), false);
  assert.equal(verifySessionCookieValue(PASSWORD, "", now), false);
});
