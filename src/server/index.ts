import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { createRequestHandler, type ServerBuild } from "react-router";
import type { ViteDevServer } from "vite";
import { createApp } from "./app.ts";
import { openDatabase } from "./db.ts";
import { createModelRunner, DEFAULT_REQUEST_TIMEOUT_MS } from "./model.ts";
import { createServerHandler, isApiPath, isLoginPath, isStaticPath, type WebHandler } from "./request.ts";
import { withResponsePolish } from "./response-polish.ts";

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
const APP_PASSWORD = process.env.APP_PASSWORD?.trim() || undefined;
if (!APP_PASSWORD) {
  console.log(JSON.stringify({ level: "warn", msg: "APP_PASSWORD 未设置，页面访问不设防" }));
}
// 模型名和网关都从环境变量读，代码里不留真实地址或密钥；名字为空时整个 runner 不启动。
const MAGPIE_BASE_URL = process.env.MAGPIE_BASE_URL?.trim() || "http://127.0.0.1:3425";
const MODEL_SCREENING_NAME = process.env.MODEL_SCREENING_NAME?.trim() || "";
const MODEL_SCORING_NAME = process.env.MODEL_SCORING_NAME?.trim() || "";
const MAGPIE_API_KEY = process.env.MAGPIE_API_KEY?.trim() || undefined;

/** 并发是进程级配置而不是设置表项；非法值回默认 2，范围 1–16。 */
function readConcurrency(name: "MODEL_SCREENING_CONCURRENCY" | "MODEL_SCORING_CONCURRENCY"): number {
  const value = Number(process.env[name] ?? "");
  return Number.isInteger(value) && value >= 1 && value <= 16 ? value : 2;
}

/** 单次模型请求超时；环境变量要求至少 1000ms，避免把正常请求误杀。 */
function readRequestTimeout(): number {
  const value = Number(process.env.MODEL_REQUEST_TIMEOUT_MS ?? "");
  return Number.isInteger(value) && value >= 1_000 ? value : DEFAULT_REQUEST_TIMEOUT_MS;
}

const httpServer = createServer();
const vite = await openVite(httpServer);
const web = await openWebHandler(vite);

const db = openDatabase(DATABASE_PATH);
const app = createApp({
  db,
  ingestToken: INGEST_TOKEN,
  appPassword: APP_PASSWORD,
  // 开发模式也由 Hono 提供 public 下的图标/favicon，让它们同样经过响应包装器。
  staticRoot: path.join(ROOT, IS_PRODUCTION ? "build/client" : "public"),
});
const modelRunner =
  MODEL_SCREENING_NAME && MODEL_SCORING_NAME
    ? createModelRunner({
        db,
        baseUrl: MAGPIE_BASE_URL,
        screeningModel: MODEL_SCREENING_NAME,
        scoringModel: MODEL_SCORING_NAME,
        apiKey: MAGPIE_API_KEY,
        screeningConcurrency: readConcurrency("MODEL_SCREENING_CONCURRENCY"),
        scoringConcurrency: readConcurrency("MODEL_SCORING_CONCURRENCY"),
        requestTimeoutMs: readRequestTimeout(),
      })
    : undefined;
modelRunner?.start();

const nodeHandler = getRequestListener(withResponsePolish(createServerHandler(app, web, APP_PASSWORD)));

if (vite) {
  httpServer.on("request", (req, res) => {
    const pathname = (req.url ?? "/").split("?")[0]!;
    // 开发模式接口与公开静态文件走 Hono（经响应包装器）；其余页面和 Vite 模块交给 Vite。
    if (isApiPath(pathname) || isLoginPath(pathname) || isStaticPath(pathname)) {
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
  // 先停 runner：它会等当前在飞的模型请求结束，之后才允许关库。
  void (async () => {
    try {
      await modelRunner?.stop();
    } finally {
      httpServer.close(() => {
        db.close();
        void vite?.close().finally(() => process.exit(0));
        if (!vite) process.exit(0);
      });
      httpServer.closeIdleConnections();
    }
  })();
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
