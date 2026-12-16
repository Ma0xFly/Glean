import * as SecureStore from "expo-secure-store";

export const API_BASE_URL = "http://101.35.46.3:8791";
const TOKEN_KEY = "glean_token";
// 服务端未配置 APP_PASSWORD 时登录返回 token:null；存哨兵值表示已登录但请求不带鉴权头。
const NO_AUTH_TOKEN = "__none__";

export type FeedView = "fresh" | "liked" | "saved" | "rejected";

export type FeedbackVerdict = "up" | "down";

export interface FeedFeedback {
  verdict: FeedbackVerdict;
  reason: string | null;
  createdAt: string;
}

/** 与服务端 feedback.ts 的上限保持一致，输入框 maxLength 同样用它。 */
export const FEEDBACK_REASON_MAX_LENGTH = 1000;

/** 与服务端 normalizeSearchQuery 的截断上限一致。 */
export const SEARCH_QUERY_MAX_LENGTH = 100;

export interface FeedTag {
  id: number;
  name: string;
  topicId: number;
  topicName: string;
  keywordId: number | null;
}

export interface FeedItem {
  id: number;
  source: string;
  url: string;
  title: string;
  author: string | null;
  publishedAt: string | null;
  firstSeenAt: string;
  summary: string | null;
  recommendation: string | null;
  score: number | null;
  read: boolean;
  bookmarked: boolean;
  tags: FeedTag[];
  rejectionReason?: string | null;
  rejectionDetail?: string | null;
}

export interface FeedItemDetail extends FeedItem {
  content: string | null;
  transcript: string | null;
  feedback: FeedFeedback | null;
  judgment: { highlights: string | null } | null;
  rejectionReason: string | null;
  rejectionDetail: string | null;
}

export interface FeedTopic {
  id: number;
  name: string;
  tags: { id: number; name: string }[];
}

export interface FeedResponse {
  items: FeedItem[];
  topics: FeedTopic[];
}

export interface FeedQuery {
  topicId?: number | null;
  tagId?: number | null;
  q?: string;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

let tokenCache: string | null | undefined;
let unauthorizedHandler: (() => void) | null = null;

async function loadToken(): Promise<string | null> {
  if (tokenCache !== undefined) return tokenCache;
  try {
    tokenCache = await SecureStore.getItemAsync(TOKEN_KEY);
  } catch {
    tokenCache = null;
  }
  return tokenCache;
}

async function saveToken(token: string | null): Promise<void> {
  const value = token ?? NO_AUTH_TOKEN;
  tokenCache = value;
  await SecureStore.setItemAsync(TOKEN_KEY, value);
}

export async function clearToken(): Promise<void> {
  tokenCache = null;
  try {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch {
    // 存储不可用时内存缓存已经清空，本次会话仍按未登录处理。
  }
}

export async function hasSession(): Promise<boolean> {
  return (await loadToken()) !== null;
}

/** 根布局注册：任意带鉴权请求返回 401 时清掉令牌并跳登录页。 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

interface ErrorPayload {
  error?: string;
  message?: string;
}

async function readJsonSafely(response: Response): Promise<ErrorPayload | null> {
  try {
    const value = (await response.json()) as unknown;
    return value !== null && typeof value === "object" ? (value as ErrorPayload) : null;
  } catch {
    return null;
  }
}

function errorMessage(payload: ErrorPayload | null, fallback: string): string {
  return payload?.message || payload?.error || fallback;
}

interface RequestOptions {
  method?: "GET" | "POST";
  body?: unknown;
  auth?: boolean;
  redirectOnUnauthorized?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.auth !== false) {
    const token = await loadToken();
    if (token && token !== NO_AUTH_TOKEN) headers.Authorization = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError("网络连接失败，请检查网络后重试", 0);
  }

  if (response.status === 401 && options.redirectOnUnauthorized !== false) {
    await clearToken();
    unauthorizedHandler?.();
    throw new ApiError("登录已过期，请重新登录", 401);
  }

  if (!response.ok) {
    const payload = await readJsonSafely(response);
    throw new ApiError(errorMessage(payload, `请求失败（${response.status}）`), response.status);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError("服务端返回了无效数据", response.status);
  }
}

export async function login(password: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
  } catch {
    throw new ApiError("网络连接失败，请检查网络后重试", 0);
  }

  // 登录接口的 401 是口令不对，不触发「会话过期」清令牌和跳转逻辑。
  if (response.status === 401) throw new ApiError("口令不对", 401);
  if (!response.ok) {
    const payload = await readJsonSafely(response);
    throw new ApiError(errorMessage(payload, `登录失败（${response.status}）`), response.status);
  }

  let data: { token: string | null };
  try {
    data = (await response.json()) as { token: string | null };
  } catch {
    throw new ApiError("服务端返回了无效数据", response.status);
  }
  await saveToken(typeof data.token === "string" ? data.token : null);
}

export async function fetchFeed(view: FeedView, query: FeedQuery = {}): Promise<FeedResponse> {
  const params = [`view=${encodeURIComponent(view)}`];
  if (query.topicId != null) params.push(`topicId=${query.topicId}`);
  if (query.tagId != null) params.push(`tagId=${query.tagId}`);
  if (query.q) params.push(`q=${encodeURIComponent(query.q)}`);
  return request<FeedResponse>(`/api/feed?${params.join("&")}`);
}

export async function fetchItem(id: number): Promise<FeedItemDetail> {
  const data = await request<{ item: FeedItemDetail }>(`/api/items/${id}`);
  return data.item;
}

export async function markRead(id: number): Promise<void> {
  await request<{ itemId: number; read: boolean }>(`/api/items/${id}/read`, { method: "POST" });
}

export async function toggleBookmark(id: number): Promise<boolean> {
  const data = await request<{ itemId: number; bookmarked: boolean }>(`/api/items/${id}/bookmark`, {
    method: "POST",
  });
  return data.bookmarked;
}

export async function saveFeedback(
  id: number,
  verdict: FeedbackVerdict,
  reason: string,
): Promise<FeedFeedback> {
  const trimmed = reason.trim();
  // 空原因不传字段；服务端会把去空白后的空串落成 null。
  const body = trimmed ? { verdict, reason: trimmed } : { verdict };
  const data = await request<{ feedback: FeedFeedback }>(`/api/items/${id}/feedback`, {
    method: "POST",
    body,
  });
  return data.feedback;
}
