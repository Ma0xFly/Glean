import type { Context } from "hono";

export type JsonBodyResult = { ok: true; value: unknown } | { ok: false };

/**
 * 统一读取 JSON 请求体。解析失败不抛错，由调用方决定 400 的文案和附带字段，
 * 这样各模块自己的错误类型（ConfigError、RuleError 等）不会被解析细节污染。
 */
export async function readJsonBody(c: Context): Promise<JsonBodyResult> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

/**
 * 统一的 400 响应，保持 { error, message? } 形状；extra 用来附带 issues 等上下文。
 * 解析失败时 error 固定为 invalid_request，message 说明具体原因。
 */
export function badRequest(c: Context, message: string, extra: Record<string, unknown> = {}) {
  return c.json({ error: "invalid_request", message, ...extra }, 400);
}
