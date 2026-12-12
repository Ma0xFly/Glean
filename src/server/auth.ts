import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

/**
 * INGEST_TOKEN 未配置时一律拒绝，避免空令牌等价于不校验。
 * 先各自散列再比较等长摘要，比较耗时不随令牌长度变化。
 */
export function ingestTokenAuth(expectedToken: string | undefined): MiddlewareHandler {
  const expectedDigest = expectedToken ? createHash("sha256").update(expectedToken, "utf8").digest() : undefined;
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const match = /^Bearer[ \t]+(.+)$/i.exec(header.trim());
    const suppliedDigest = match ? createHash("sha256").update(match[1]!, "utf8").digest() : undefined;
    if (!expectedDigest || !suppliedDigest || !timingSafeEqual(suppliedDigest, expectedDigest)) {
      c.header("WWW-Authenticate", "Bearer");
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
}
