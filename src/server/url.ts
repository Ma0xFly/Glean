// 网址归一化只服务于条目身份：去掉会让同一内容变成不同键的差异，保留会影响内容的差异。
// 做法沿用 LumenBrief：去锚点、去追踪参数、统一小写主机与 https；公众号只认四个必要参数。

// B站 的分享链接会带上这些参数（spm_id_from、share_* 等），同一视频的每次分享都不同。
const TRACKING_PARAMS =
  /^(utm_[a-z]+|spm|spm_id_from|vd_source|from|ref|ref_src|ref_url|source|share_source|share_token|share_medium|share_plat|share_session_id|share_tag|unique_k|fbclid|gclid|igshid|mc_cid|mc_eid|_hsenc|_hsmi|scene|chksm|sessionid|srcid|clicktime|enterid|mkt_tok)$/i;

/** 返回用于全库去重的规范网址；不是 http(s) 网址时返回 null。 */
export function normalizeUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  url.hash = "";
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
  url.protocol = "https:";
  if (url.port === "443" || url.port === "80") url.port = "";

  // 公众号文章的阅读页带很多会话与分享参数，只有这四个决定是哪一篇。
  if (url.hostname === "mp.weixin.qq.com") {
    const keep = ["__biz", "mid", "idx", "sn"];
    const params = new URLSearchParams();
    for (const key of keep) {
      const value = url.searchParams.get(key);
      if (value) params.set(key, value);
    }
    url.search = params.toString();
  } else {
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
    }
    // 参数顺序不改变内容，排序后再比较。
    url.searchParams.sort();
  }

  // 路径末尾的斜杠不影响内容，且可能出现在查询串之前，先单独去掉。
  if (url.pathname !== "/" && url.pathname.endsWith("/")) url.pathname = url.pathname.slice(0, -1);
  return url.toString();
}
