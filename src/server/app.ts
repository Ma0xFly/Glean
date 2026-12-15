import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { ingestTokenAuth } from "./auth.ts";
import { registerBookmarkRoutes } from "./bookmarks.ts";
import { registerConfigRoutes } from "./config.server.ts";
import { registerFeedRoutes } from "./feed.ts";
import { registerFeedbackRoutes } from "./feedback.ts";
import { createIngestFailureHandler, createIngestHandler, ingestBodyLimit } from "./ingest.ts";
import { registerManualRoutes } from "./manual.ts";
import { registerModelSettingsRoutes } from "./model-settings.ts";
import { registerReadRoutes } from "./reads.ts";
import { ensureRulesConsistent, registerRuleRoutes } from "./rules.ts";
import { registerRunRoutes } from "./runs.ts";

export interface AppOptions {
  db: DatabaseSync;
  ingestToken: string | undefined;
  /** 生产模式下由同一个进程提供 build/client；开发模式交给 Vite。 */
  staticRoot?: string;
}

export function createApp({ db, ingestToken, staticRoot }: AppOptions): Hono {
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
