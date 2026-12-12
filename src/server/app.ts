import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { ingestTokenAuth } from "./auth.ts";
import { createIngestFailureHandler, createIngestHandler, ingestBodyLimit } from "./ingest.ts";

export interface AppOptions {
  db: DatabaseSync;
  ingestToken: string | undefined;
  /** 生产模式下由同一个进程提供 build/client；开发模式交给 Vite。 */
  staticRoot?: string;
}

export function createApp({ db, ingestToken, staticRoot }: AppOptions): Hono {
  const app = new Hono();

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

  if (staticRoot) {
    // 只有带哈希的构建资源走静态文件；其余路径交给 React Router 渲染。
    app.use("/assets/*", serveStatic({ root: staticRoot }));
  }

  return app;
}
