import type { Hono } from "hono";

export type WebHandler = (request: Request) => Promise<Response>;

/** GET、HEAD、OPTIONS 不改数据，跨站读取照常放行。 */
const SAFE_METHODS: Record<string, true> = { GET: true, HEAD: true, OPTIONS: true };

export function isCrossSiteWrite(request: Request): boolean {
  return !SAFE_METHODS[request.method] && request.headers.get("sec-fetch-site") === "cross-site";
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
    if (pathname === "/health" || pathname.startsWith("/api/") || pathname.startsWith("/assets/")) {
      return await app.fetch(request);
    }
    return web(request);
  };
}
