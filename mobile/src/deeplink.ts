import * as Linking from "expo-linking";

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

/** 源平台 App 的直达 scheme；公众号没有可靠深链，和其他链接一样回落系统浏览器。 */
export function buildNativeUrl(rawUrl: string): string | null {
  const parsed = parseUrl(rawUrl);
  if (!parsed) return null;

  if (hostMatches(parsed.host, "bilibili.com")) {
    const match = /\/video\/(BV[0-9A-Za-z]+)/.exec(parsed.path);
    return match?.[1] ? `bilibili://video/${match[1]}` : null;
  }

  if (hostMatches(parsed.host, "x.com") || hostMatches(parsed.host, "twitter.com")) {
    const match = /^\/[^/]+\/status\/(\d+)/.exec(parsed.path);
    return match?.[1] ? `twitter://status?id=${match[1]}` : null;
  }

  return null;
}

/**
 * 先试源平台 App，打不开（没装 App 等）再回落原 URL 交给系统浏览器。
 * 所有异常都在这里吞掉，外链失败不能把当前页面弄崩。
 */
export async function openItemUrl(rawUrl: string): Promise<void> {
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
