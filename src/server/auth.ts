import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

export const SESSION_COOKIE_NAME = "glean_session";
/** 会话有效期 30 天；Cookie 的 Max-Age 和值里的过期时间共用这一来源，避免两处漂移。 */
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

/**
 * 先各自散列再比较等长摘要，比较耗时不随输入长度变化。
 * 空串或未定义都视为未配置，避免空口令等价于不校验。
 */
export function secretMatches(expected: string | undefined, supplied: string | undefined): boolean {
  if (!expected || supplied === undefined) return false;
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const suppliedDigest = createHash("sha256").update(supplied, "utf8").digest();
  return timingSafeEqual(suppliedDigest, expectedDigest);
}

/** 过期时间写进值里并签名，客户端无法自行延长会话；Max-Age 与这里共用 SESSION_TTL_MS，Cookie 生命周期和令牌过期保持一致。 */
export function createSessionCookieValue(password: string, now = Date.now()): string {
  const expiresAt = now + SESSION_TTL_MS;
  const signature = createHmac("sha256", password).update(`glean-session:${expiresAt}`).digest("hex");
  return `${expiresAt}.${signature}`;
}

/** 先按格式拒绝畸形值再比较签名；正好到期按已过期处理。 */
export function verifySessionCookieValue(password: string, value: string, now = Date.now()): boolean {
  const match = /^([1-9]\d*)\.([0-9a-f]{64})$/.exec(value);
  if (!match) return false;
  const expiresRaw = match[1]!;
  const signature = match[2]!;
  const expiresAt = Number(expiresRaw);
  // 超出安全整数范围无法可靠比较。
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return false;
  const expected = createHmac("sha256", password).update(`glean-session:${expiresRaw}`).digest("hex");
  return timingSafeEqual(Buffer.from(signature, "utf8"), Buffer.from(expected, "utf8"));
}

/** 读取并校验会话 Cookie，供页面网关、登录页和接口中间件共用同一判定。 */
export function hasValidSession(password: string, cookieHeader: string | null | undefined, now = Date.now()): boolean {
  const value = readSessionCookie(cookieHeader);
  return value !== undefined && verifySessionCookieValue(password, value, now);
}

/** 从 Cookie 头里取 glean_session；精确匹配名字，避免和相似前缀的 Cookie 混淆。 */
function readSessionCookie(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === SESSION_COOKIE_NAME) {
      return part.slice(separator + 1).trim();
    }
  }
  return undefined;
}

/** 从 Authorization 头解析 Bearer 令牌；大小写不敏感，和入库鉴权保持同一格式。 */
function parseBearerToken(header: string | undefined): string | undefined {
  const match = /^Bearer[ \t]+(.+)$/i.exec((header ?? "").trim());
  return match?.[1];
}

/** App 用 Authorization: Bearer <glean_session 值> 访问接口，和 Cookie 共用签名与过期校验。 */
export function hasValidBearerSession(
  password: string,
  authorization: string | null | undefined,
  now = Date.now(),
): boolean {
  const value = parseBearerToken(authorization ?? undefined);
  return value !== undefined && verifySessionCookieValue(password, value, now);
}

/** 非入库接口允许持有 INGEST_TOKEN 的脚本绕过页面会话，复用同一比较逻辑。 */
export function bearerTokenMatches(expectedToken: string | undefined, header: string | undefined): boolean {
  return secretMatches(expectedToken, parseBearerToken(header));
}

/**
 * INGEST_TOKEN 未配置时一律拒绝，避免空令牌等价于不校验。
 * 先各自散列再比较等长摘要，比较耗时不随令牌长度变化。
 */
export function ingestTokenAuth(expectedToken: string | undefined): MiddlewareHandler {
  return async (c, next) => {
    if (!bearerTokenMatches(expectedToken, c.req.header("authorization"))) {
      c.header("WWW-Authenticate", "Bearer");
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
}
