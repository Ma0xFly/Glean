import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { createGzip } from "node:zlib";
import { ASSET_PREFIX, isLoginPath, isStaticPath, type WebHandler } from "./request.ts";

const COMPRESSIBLE_TYPES: Record<string, true> = {
  "application/json": true,
  "application/javascript": true,
  "application/xml": true,
  "image/svg+xml": true,
};
const STATIC_CACHE_IMMUTABLE = "public, max-age=31536000, immutable";
const STATIC_CACHE_DAY = "public, max-age=86400";

function mediaType(contentType: string | null): string {
  return (contentType ?? "").split(";", 1)[0]!.trim().toLowerCase();
}

function isCompressibleType(contentType: string | null): boolean {
  const type = mediaType(contentType);
  return type.startsWith("text/") || COMPRESSIBLE_TYPES[type] === true;
}

/** 解析 Accept-Encoding：显式 gzip 且 q 不为 0 才压，避免忽略 q=0 把客户端明确拒绝的格式发回去。 */
function acceptsGzip(header: string | null): boolean {
  if (!header) return false;
  let wildcard = false;
  for (const part of header.split(",")) {
    const [rawEncoding, ...rawParams] = part.trim().toLowerCase().split(";");
    const encoding = rawEncoding?.trim();
    if (!encoding) continue;
    let q = 1;
    for (const param of rawParams) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(param);
      if (match) {
        const parsed = Number(match[1]);
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (encoding === "gzip" || encoding === "x-gzip") return q > 0;
    if (encoding === "*" && q > 0) wildcard = true;
  }
  return wildcard;
}

/** 返回是否修改了响应头，方便调用方决定要不要重建 Response。 */
function ensureVary(headers: Headers, token: string): boolean {
  const existing = headers.get("vary");
  if (!existing) {
    headers.set("Vary", token);
    return true;
  }
  const tokens = existing.split(",").map((value) => value.trim().toLowerCase());
  if (tokens.includes("*") || tokens.includes(token.toLowerCase())) return false;
  headers.set("Vary", `${existing}, ${token}`);
  return true;
}

function etagFromBuffer(buffer: ArrayBuffer): string {
  const digest = createHash("sha256").update(new Uint8Array(buffer)).digest("base64url").slice(0, 22);
  return `W/"${digest}"`;
}

/**
 * 静态文件的 ETag 只依赖元数据（路径/完整大小/Last-Modified），不读整份 body，
 * 这样压缩仍然可以直接流式输出，不必把大资源整个攒进内存。
 */
function etagFromStaticHeaders(pathname: string, headers: Headers): string {
  const totalFromRange = headers.get("content-range")?.split("/", 2)[1];
  const totalSize = totalFromRange ?? headers.get("content-length") ?? "";
  const basis = `${pathname}|${headers.get("last-modified") ?? ""}|${totalSize}`;
  const digest = createHash("sha256").update(basis).digest("base64url").slice(0, 16);
  return `W/"s-${digest}"`;
}

function stripWeakPrefix(tag: string): string {
  return tag.trim().replace(/^W\//i, "");
}

function ifNoneMatchMatches(header: string | null, etag: string | null): boolean {
  if (!header || !etag) return false;
  const target = stripWeakPrefix(etag);
  return header.split(",").some((candidate) => {
    const value = candidate.trim();
    return value === "*" || stripWeakPrefix(value) === target;
  });
}

function isEtagApiPath(pathname: string): boolean {
  return pathname === "/api/feed" || pathname.startsWith("/api/feed/") || /^\/api\/items\/[^/]+$/.test(pathname);
}

function shouldEtagResponse(request: Request, pathname: string, response: Response): boolean {
  if (request.method !== "GET" || response.status !== 200) return false;
  if (isLoginPath(pathname) || isStaticPath(pathname)) return false;
  if (isEtagApiPath(pathname) || pathname.endsWith(".data")) return true;
  return mediaType(response.headers.get("content-type")) === "text/html";
}

function cancelBody(response: Response): void {
  // 304 不再读取原 body；主动取消，避免静态文件流一直挂到 GC。
  if (response.body) void response.body.cancel().catch(() => {});
}

function notModified(response: Response, headers: Headers): Response {
  headers.delete("content-length");
  return new Response(null, { status: 304, statusText: response.statusText, headers });
}

/** 只预读第一块判断是否为空，之后直接流式压缩，不把完整 body 攒进内存。 */
async function gzipIfNonEmpty(body: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array> | null> {
  const reader = body.getReader();
  const first = await reader.read();
  if (first.done) return null;
  const firstChunk = first.value;
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(firstChunk);
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  const compressed = Readable.fromWeb(source as unknown as NodeReadableStream<Uint8Array>).pipe(createGzip());
  return Readable.toWeb(compressed) as unknown as ReadableStream<Uint8Array>;
}

/**
 * 统一响应出口：静态资源缓存头、页面/数据/接口的弱 ETag 与 304、可压内容的流式 gzip。
 * 顺序上先算 ETag（页面/数据需要缓冲算哈希）再决定是否压缩，避免 304 带 gzip 壳。
 */
export async function polishResponse(request: Request, response: Response): Promise<Response> {
  const { pathname } = new URL(request.url);
  const headers = new Headers(response.headers);
  const contentType = headers.get("content-type");
  const compressibleType = isCompressibleType(contentType);
  let headersModified = false;

  const setHeader = (name: string, value: string): void => {
    if (headers.get(name) === value) return;
    headers.set(name, value);
    headersModified = true;
  };
  const deleteHeader = (name: string): void => {
    if (!headers.has(name)) return;
    headers.delete(name);
    headersModified = true;
  };

  if (
    request.method === "GET" &&
    isStaticPath(pathname) &&
    (response.status === 200 || response.status === 206 || response.status === 304)
  ) {
    // 构建产物文件名带内容 hash，可一年 immutable；图标/favicon 文件名不变，只缓存一天。
    setHeader("Cache-Control", pathname.startsWith(ASSET_PREFIX) ? STATIC_CACHE_IMMUTABLE : STATIC_CACHE_DAY);
    if (!headers.has("etag")) setHeader("ETag", etagFromStaticHeaders(pathname, headers));
    if (compressibleType && ensureVary(headers, "Accept-Encoding")) headersModified = true;
    if (response.status === 200 && ifNoneMatchMatches(request.headers.get("if-none-match"), headers.get("etag"))) {
      cancelBody(response);
      return notModified(response, headers);
    }
  }

  let workingBody: ReadableStream<Uint8Array> | null = response.body;
  let bodyModified = false;

  if (shouldEtagResponse(request, pathname, response)) {
    // 页面 HTML 是流；这里按需求缓冲算内容哈希（约 1MB），data/JSON 同样走这条路径。
    const buffer = await response.arrayBuffer();
    const etag = etagFromBuffer(buffer);
    setHeader("ETag", etag);
    setHeader("Cache-Control", "private, no-cache");
    if (compressibleType && ensureVary(headers, "Accept-Encoding")) headersModified = true;
    if (ifNoneMatchMatches(request.headers.get("if-none-match"), etag)) {
      return notModified(response, headers);
    }
    workingBody = buffer.byteLength > 0 ? new Response(buffer).body : null;
    bodyModified = true;
  } else {
    const status = response.status;
    const isRedirect = status >= 300 && status < 400 && status !== 304;
    if (request.method !== "GET" || isLoginPath(pathname) || isRedirect || status >= 400) {
      setHeader("Cache-Control", "no-store");
    }
  }

  // Vary 描述的是表示协商（同一 URL 可能返回 gzip/明文），所以 200 和 304 都要带，
  // 不能只在真正压缩时才加；未知状态（如 206）不参与这里的编码协商。
  if ((response.status === 200 || response.status === 304) && compressibleType) {
    if (ensureVary(headers, "Accept-Encoding")) headersModified = true;
  }

  const compressible =
    response.status === 200 &&
    !headers.has("content-encoding") &&
    compressibleType &&
    workingBody !== null &&
    headers.get("content-length") !== "0";
  if (compressible && workingBody && acceptsGzip(request.headers.get("accept-encoding"))) {
    const compressed = await gzipIfNonEmpty(workingBody);
    if (compressed) {
      deleteHeader("content-length");
      setHeader("Content-Encoding", "gzip");
      return new Response(compressed, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    // 空 body 不压缩；流已经被预读消费掉，改回空响应。
    workingBody = null;
    bodyModified = true;
  }

  if (headersModified || bodyModified) {
    return new Response(workingBody, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  return response;
}

export function withResponsePolish(handler: WebHandler): WebHandler {
  return async (request) => polishResponse(request, await handler(request));
}
