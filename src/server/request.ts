import type { Hono } from "hono";

export type WebHandler = (request: Request) => Promise<Response>;

/** GET、HEAD、OPTIONS 不改数据，跨站读取照常放行。 */
const SAFE_METHODS: Record<string, true> = { GET: true, HEAD: true, OPTIONS: true };

function isCrossSiteWrite(request: Request): boolean {
  return !SAFE_METHODS[request.method] && request.headers.get("sec-fetch-site") === "cross-site";
}

/** 健康检查和接口由 Hono 处理；开发模式也靠它决定是否绕过 Vite。 */
export function isApiPath(pathname: string): boolean {
  return pathname === "/health" || pathname.startsWith("/api/");
}

// 图标等公开静态文件（public/ 拷进 build/client）：同样交给 Hono 的静态中间件，
// 不补这一条的话会落进 React Router 被当成路由 404。
const STATIC_FILES = new Set(["/favicon.ico", "/favicon-32.png", "/apple-touch-icon.png"]);

function isStaticPath(pathname: string): boolean {
  return pathname.startsWith("/assets/") || pathname.startsWith("/icons/") || STATIC_FILES.has(pathname);
}

/**
 * 整站请求入口。跨站写请求必须在分发前拒绝：页面表单由 React Router 的 action 处理，
 * 不经过 Hono，只在 Hono 中间件里检查会漏掉配置、规则、手动添加和反馈这些页面操作。
 */
export function createServerHandler(app: Hono, web: WebHandler): WebHandler {
  return async (request) => {
    if (isCrossSiteWrite(request)) {
      return Response.json({ error: "cross_site_request", message: "不接受跨站写请求" }, { status: 403 });
    }
    const { pathname } = new URL(request.url);
    if (isApiPath(pathname) || isStaticPath(pathname)) {
      return await app.fetch(request);
    }
    return web(request);
  };
}
