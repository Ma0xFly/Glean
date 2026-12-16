import type { Hono } from "hono";
import { hasValidSession } from "./auth.ts";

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

export const ASSET_PREFIX = "/assets/";
export const ICON_PREFIX = "/icons/";
// 图标等公开静态文件（public/ 拷进 build/client）：同样交给 Hono 的静态中间件，
// 不补这一条的话会落进 React Router 被当成路由 404。
export const STATIC_FILES = ["/favicon.ico", "/favicon-32.png", "/apple-touch-icon.png"] as const;
const STATIC_FILE_SET: Record<string, true> = {
  "/favicon.ico": true,
  "/favicon-32.png": true,
  "/apple-touch-icon.png": true,
};

export function isStaticPath(pathname: string): boolean {
  return pathname.startsWith(ASSET_PREFIX) || pathname.startsWith(ICON_PREFIX) || STATIC_FILE_SET[pathname] === true;
}

const LOGIN_PATHS: Record<string, true> = { "/login": true, "/logout": true };

export function isLoginPath(pathname: string): boolean {
  return LOGIN_PATHS[pathname] === true;
}

/** 由 Hono 处理的路径；包含静态资源，createServerHandler 据此直接分发而不落入页面路由。 */
export function isServerPath(pathname: string): boolean {
  return isApiPath(pathname) || isStaticPath(pathname) || isLoginPath(pathname);
}

const AUTH_EXEMPT_EXACT: Record<string, true> = {
  "/health": true,
  "/api/auth/login": true,
  "/api/ingest": true,
};

/** 不做会话校验的路径：公开的健康检查、App 登录换令牌、登录登出、静态资源，以及自带 INGEST_TOKEN 鉴权的入库接口。 */
export function isAuthExemptPath(pathname: string): boolean {
  return isLoginPath(pathname) || AUTH_EXEMPT_EXACT[pathname] === true || pathname.startsWith("/api/ingest/") || isStaticPath(pathname);
}

/**
 * 整站请求入口。跨站写请求必须在分发前拒绝：页面表单由 React Router 的 action 处理，
 * 不经过 Hono，只在 Hono 中间件里检查会漏掉配置、规则、手动添加和反馈这些页面操作。
 * 配置了 APP_PASSWORD 时，页面请求在这里先检查会话；接口和静态路径交给 Hono 各自处理。
 */
export function createServerHandler(app: Hono, web: WebHandler, appPassword?: string): WebHandler {
  return async (request) => {
    if (isCrossSiteWrite(request)) {
      return Response.json({ error: "cross_site_request", message: "不接受跨站写请求" }, { status: 403 });
    }
    const { pathname } = new URL(request.url);
    if (isServerPath(pathname)) {
      return await app.fetch(request);
    }
    if (appPassword && !isAuthExemptPath(pathname) && !hasValidSession(appPassword, request.headers.get("cookie"))) {
      return new Response(null, { status: 302, headers: { Location: "/login" } });
    }
    return web(request);
  };
}
