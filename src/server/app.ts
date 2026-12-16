import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import {
  bearerTokenMatches,
  createSessionCookieValue,
  hasValidBearerSession,
  hasValidSession,
  ingestTokenAuth,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  secretMatches,
} from "./auth.ts";
import { registerBookmarkRoutes } from "./bookmarks.ts";
import { registerConfigRoutes } from "./config.server.ts";
import { registerFeedRoutes } from "./feed.ts";
import { registerFeedbackRoutes } from "./feedback.ts";
import { readJsonBody } from "./http.ts";
import { createIngestFailureHandler, createIngestHandler, ingestBodyLimit } from "./ingest.ts";
import { registerManualRoutes } from "./manual.ts";
import { registerModelSettingsRoutes } from "./model-settings.ts";
import { registerReadRoutes } from "./reads.ts";
import { ensureRulesConsistent, registerRuleRoutes } from "./rules.ts";
import { registerRunRoutes } from "./runs.ts";
import { isAuthExemptPath } from "./request.ts";

export interface AppOptions {
  db: DatabaseSync;
  ingestToken: string | undefined;
  /** 设置了才启用口令登录；未设置时保持页面和接口公开。 */
  appPassword?: string;
  /** 生产模式下由同一个进程提供 build/client；开发模式交给 Vite。 */
  staticRoot?: string;
}

/** 登录页不走 React 应用：未登录时连页面 bundle 都不该加载，内联样式足够。 */
function renderLoginPage(showError = false): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>登录 · Glean</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #faf9f6;
    color: #202a30;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  main {
    width: min(360px, calc(100vw - 32px));
    padding: 32px;
    background: #ffffff;
    border-radius: 12px;
    box-shadow: 0 8px 24px rgba(32, 42, 48, 0.08);
  }
  h1 { margin: 0 0 8px; font-size: 28px; }
  p { margin: 0 0 24px; color: #5f6b73; }
  .error { margin: 0 0 16px; color: #b42318; }
  label { display: block; margin-bottom: 8px; font-weight: 600; }
  input {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid #d5d9dc;
    border-radius: 8px;
    font: inherit;
    color: inherit;
  }
  button {
    width: 100%;
    margin-top: 16px;
    padding: 10px 12px;
    border: 0;
    border-radius: 8px;
    background: #176b75;
    color: #ffffff;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
</style>
</head>
<body>
<main>
  <h1>Glean</h1>
  <p>输入口令</p>
  ${showError ? '<p class="error" role="alert">口令不对</p>' : ""}
  <form method="post" action="/login">
    <label>口令</label>
    <input type="password" name="password">
    <button type="submit">进入</button>
  </form>
</main>
</body>
</html>`;
}

export function createApp({ db, ingestToken, appPassword, staticRoot }: AppOptions): Hono {
  const app = new Hono();

  // 停机期间规则可能被改过：启动时按指纹判断一次，必要时先重判全库再对外服务。
  ensureRulesConsistent(db);

  app.get("/health", (c) => {
    let databaseOk = true;
    try {
      db.prepare("SELECT 1").get();
    } catch {
      databaseOk = false;
    }
    return c.json({ status: databaseOk ? "ok" : "error", database: databaseOk }, databaseOk ? 200 : 503);
  });

  app.get("/login", (c) => {
    // 未配置口令时登录没有意义；已有有效会话也直接回首页，避免重复登录。
    if (!appPassword) return c.redirect("/", 302);
    if (hasValidSession(appPassword, c.req.header("cookie"))) {
      return c.redirect("/", 302);
    }
    return c.html(renderLoginPage());
  });

  app.post("/login", async (c) => {
    if (!appPassword) return c.redirect("/", 302);
    const body = await c.req.parseBody();
    const password = typeof body.password === "string" ? body.password : undefined;
    if (!secretMatches(appPassword, password)) {
      return c.html(renderLoginPage(true), 401);
    }
    c.header(
      "Set-Cookie",
      `${SESSION_COOKIE_NAME}=${createSessionCookieValue(appPassword)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
    );
    return c.redirect("/", 303);
  });

  app.post("/logout", (c) => {
    c.header("Set-Cookie", `${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/`);
    return c.redirect("/login", 303);
  });

  if (appPassword) {
    // 入库接口自己校验 INGEST_TOKEN，其余 /api/* 要求会话 Cookie、App 的 Bearer 会话令牌或入库令牌；
    // 脚本可继续用同一入库令牌调用后台接口，避免采集端和页面共用口令。
    app.use("/api/*", async (c, next) => {
      if (
        !isAuthExemptPath(c.req.path) &&
        !hasValidSession(appPassword, c.req.header("cookie")) &&
        !hasValidBearerSession(appPassword, c.req.header("authorization")) &&
        !bearerTokenMatches(ingestToken, c.req.header("authorization"))
      ) {
        return c.json({ error: "unauthorized" }, 401);
      }
      await next();
    });
  }

  // App 用 JSON 口令换会话令牌；和网页登录共用 HMAC，令牌值就是 glean_session 的内容。
  app.post("/api/auth/login", async (c) => {
    if (!appPassword) return c.json({ token: null });

    const body = await readJsonBody(c);
    const password =
      body.ok &&
      body.value !== null &&
      typeof body.value === "object" &&
      !Array.isArray(body.value) &&
      "password" in body.value
        ? body.value.password
        : undefined;
    if (typeof password !== "string" || !secretMatches(appPassword, password)) {
      return c.json({ error: "unauthorized" }, 401);
    }

    // 令牌签名和 expiresAt 用同一个 now，避免跨毫秒导致客户端拿到的过期时间和令牌内不一致。
    const now = Date.now();
    return c.json({ token: createSessionCookieValue(appPassword, now), expiresAt: now + SESSION_TTL_MS });
  });

  const auth = ingestTokenAuth(ingestToken);
  app.use("/api/ingest", auth);
  app.use("/api/ingest/*", auth);
  app.post("/api/ingest", ingestBodyLimit, createIngestHandler(db));
  app.post("/api/ingest/failure", createIngestFailureHandler(db));

  // 配置接口必须在令牌中间件之后登记，/api/ingest/config 才会先经过鉴权。
  registerConfigRoutes(app, db);
  // 信息流读取接口公开，页面和测试共用同一套查询。
  registerFeedRoutes(app, db);
  registerFeedbackRoutes(app, db);
  registerBookmarkRoutes(app, db);
  registerReadRoutes(app, db);
  // 模型设置也是后台接口的一部分：读取层每次查库，保存后无需重启。
  registerModelSettingsRoutes(app, db);
  // 规则管理接口和页面 action 共用 src/server/rules.ts 里的同一套校验与重判。
  registerRuleRoutes(app, db);
  // 手动添加不受入库令牌限制：它和后台配置一样是本机单用户操作。
  registerManualRoutes(app, db);
  // 运行状态页和接口共用同一份「每信源最近一轮」查询。
  registerRunRoutes(app, db);

  if (staticRoot) {
    // 只有带哈希的构建资源走静态文件；其余路径交给 React Router 渲染。
    app.use("/assets/*", serveStatic({ root: staticRoot }));
    // 品牌图标从 public/ 拷到 build/client 根；不在这里放行的话会被当成路由 404。
    for (const file of ["/favicon.ico", "/favicon-32.png", "/apple-touch-icon.png"]) {
      app.use(file, serveStatic({ root: staticRoot }));
    }
    app.use("/icons/*", serveStatic({ root: staticRoot }));
  }

  return app;
}
