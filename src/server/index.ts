import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { createRequestHandler, type ServerBuild } from "react-router";
import type { ViteDevServer } from "vite";
import { createApp } from "./app.ts";
import { openDatabase } from "./db.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
// process.loadEnvFile 而不是 --env-file：Node 22 的 --watch 收到不存在的 .env 会直接崩。
try {
  process.loadEnvFile(path.resolve(process.cwd(), ".env"));
} catch {
  // .env 是可选的；容器里只靠环境变量。
}
const IS_PRODUCTION = process.env.NODE_ENV === "production";
const HOST = process.env.HOST?.trim() || "127.0.0.1";
const configuredPort = Number(process.env.PORT ?? 8791);
const PORT = Number.isInteger(configuredPort) && configuredPort >= 0 && configuredPort <= 65_535 ? configuredPort : 8791;
const DATABASE_PATH = path.resolve(process.cwd(), process.env.DATABASE_PATH?.trim() || "data/glean.db");
const INGEST_TOKEN = process.env.INGEST_TOKEN;

type WebHandler = (request: Request) => Promise<Response>;

const httpServer = createServer();
const vite = await openVite(httpServer);
const web = await openWebHandler(vite);

const db = openDatabase(DATABASE_PATH);
const app = createApp({
  db,
  ingestToken: INGEST_TOKEN,
  staticRoot: IS_PRODUCTION ? path.join(ROOT, "build/client") : undefined,
});

const nodeHandler = getRequestListener(async (request) => {
  const { pathname } = new URL(request.url);
  if (pathname === "/health" || pathname.startsWith("/api/") || pathname.startsWith("/assets/")) {
    return app.fetch(request);
  }
  return web(request);
});

if (vite) {
  httpServer.on("request", (req, res) => {
    const pathname = (req.url ?? "/").split("?")[0]!;
    if (pathname === "/health" || pathname.startsWith("/api/")) {
      void nodeHandler(req, res);
      return;
    }
    vite.middlewares(req, res, (error?: unknown) => {
      if (error) {
        console.error(JSON.stringify({ level: "error", msg: "vite middleware failed", error: String(error) }));
        if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(res.headersSent ? undefined : "Internal error");
        return;
      }
      void nodeHandler(req, res);
    });
  });
} else {
  httpServer.on("request", (req, res) => void nodeHandler(req, res));
}

httpServer.listen(PORT, HOST, () => {
  const address = httpServer.address();
  const port = typeof address === "object" && address ? address.port : PORT;
  console.log(JSON.stringify({ level: "info", msg: "glean listening", host: HOST, port, database: DATABASE_PATH, mode: IS_PRODUCTION ? "production" : "development" }));
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(JSON.stringify({ level: "info", msg: "glean stopping", signal }));
  httpServer.close(() => {
    db.close();
    void vite?.close().finally(() => process.exit(0));
    if (!vite) process.exit(0);
  });
  httpServer.closeIdleConnections();
  setTimeout(() => process.exit(1), 5_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

/** 开发模式让 Vite 以中间件方式挂在同一个端口上，生产模式不需要 Vite。 */
async function openVite(server: Server): Promise<ViteDevServer | undefined> {
  if (IS_PRODUCTION) return undefined;
  // 生产镜像用 npm ci --omit=dev 安装，没有 vite；静态导入会让生产启动直接失败。
  const { createServer: createViteServer } = await import("vite");
  return createViteServer({
    appType: "custom",
    server: { middlewareMode: true, ws: { server } },
  });
}

async function openWebHandler(viteServer: ViteDevServer | undefined): Promise<WebHandler> {
  if (viteServer) {
    return createRequestHandler(
      () => viteServer.ssrLoadModule("virtual:react-router/server-build") as Promise<ServerBuild>,
      "development",
    );
  }
  const serverBuildPath = path.join(ROOT, "build/server/index.js");
  if (!existsSync(serverBuildPath)) {
    throw new Error(`Web build is missing at ${serverBuildPath}; run "npm run build" first.`);
  }
  const build = (await import(pathToFileURL(serverBuildPath).href)) as ServerBuild;
  return createRequestHandler(build, "production");
}
