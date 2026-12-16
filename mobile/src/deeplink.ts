import * as Linking from "expo-linking";
import { router } from "expo-router";

interface ParsedUrl {
  host: string;
  path: string;
}

// 不用全局 URL：RN 的 URL 实现不完整，这里只解析信源链接需要的 host 和 path。
function parseUrl(rawUrl: string): ParsedUrl | null {
  const match = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(rawUrl.trim());
  if (!match?.[1]) return null;
  const host = match[1].toLowerCase().replace(/:\d+$/, "");
  return { host, path: match[2] || "/" };
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function isHttpUrl(rawUrl: string): boolean {
  return parseUrl(rawUrl) !== null;
}

/**
 * 公众号文章在 App 内阅读页打开；第三方 App 没有可靠直达微信文章的 scheme。
 * 其它来源（包括未知 host）仍按原逻辑走深链或系统浏览器。
 */
function isWechatArticleUrl(rawUrl: string): boolean {
  const parsed = parseUrl(rawUrl);
  return parsed !== null && hostMatches(parsed.host, "mp.weixin.qq.com");
}

/**
 * 源平台 App 的直达 scheme；公众号没有可靠深链，由阅读页在 App 内展示。
 * X 故意不做 scheme 转换：twitter://status 深链在 NewX（12.46+）只打开首页推荐流、不定位帖子；
 * 直接交 https 链接走系统 App Links 进 X，X 会在首页顶部定位到该帖（与 Chrome 网页“打开 X”一致）。
 */
function buildNativeUrl(rawUrl: string): string | null {
  const parsed = parseUrl(rawUrl);
  if (!parsed) return null;

  if (hostMatches(parsed.host, "bilibili.com")) {
    const match = /\/video\/(BV[0-9A-Za-z]+)/.exec(parsed.path);
    return match?.[1] ? `bilibili://video/${match[1]}` : null;
  }

  return null;
}

const WECHAT_APP_SCHEME = "weixin://";

/** Android 11+ 需要 app.json 的 weixin scheme <queries> 才能准确探测是否安装微信。 */
export async function canOpenWechatApp(): Promise<boolean> {
  try {
    return await Linking.canOpenURL(WECHAT_APP_SCHEME);
  } catch {
    return false;
  }
}

export async function openWechatApp(): Promise<boolean> {
  try {
    await Linking.openURL(WECHAT_APP_SCHEME);
    return true;
  } catch {
    return false;
  }
}

/**
 * 先试源平台 App，打不开（没装 App 等）再回落原 URL 交给系统浏览器。
 * 所有异常都在这里吞掉，外链失败不能把当前页面弄崩。
 */
async function openItemUrl(rawUrl: string): Promise<void> {
  const nativeUrl = buildNativeUrl(rawUrl);
  if (nativeUrl) {
    try {
      await Linking.openURL(nativeUrl);
      return;
    } catch {
      // 没装对应 App 或系统无法解析该 scheme，继续走浏览器。
    }
  }
  try {
    await Linking.openURL(rawUrl);
  } catch {
    // 连系统浏览器都没有可用 Activity 时保持当前页。
  }
}

/** 列表标题和详情页的统一外链入口：公众号先去阅读页并自动跳微信，其余走深链/浏览器。 */
export async function openItemSource(item: { url: string; title: string }): Promise<void> {
  try {
    if (isWechatArticleUrl(item.url)) {
      // auto=wechat：阅读页加载完文章后自动走页面自带的「前往微信」票据跳进微信；
      // 失败时留在阅读页（可手动看或菜单里重试）。
      router.push({ pathname: "/reader", params: { url: item.url, title: item.title, auto: "wechat" } });
      return;
    }
    await openItemUrl(item.url);
  } catch {
    // 路由跳转失败也不能把当前页弄崩，与 openItemUrl 的外链兜底保持一致。
  }
}
