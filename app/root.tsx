import type { ReactNode } from "react";
import { Links, Meta, Outlet, Scripts, ScrollRestoration, useLoaderData, useLocation } from "react-router";
import { getDatabase } from "../src/server/database.ts";
import { readFeedTopics } from "../src/server/feed.ts";
import { SiteShell } from "./components/shell/SiteShell";
import { APPEARANCE_BOOT_SCRIPT } from "./components/theme";
import "./app.css";

export async function loader() {
  // 侧边栏要按主题导航；主题列表很少变，和首页共用同一个读取函数。
  return { topics: readFeedTopics(getDatabase()) };
}

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#faf9f6" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#13191c" />
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="icon" type="image/png" href="/favicon-32.png" sizes="32x32" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        {/* 首帧之前定主题，避免暗色用户看到一闪而过的浅色；脚本必须内联，不能等模块加载。 */}
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_BOOT_SCRIPT }} />
        {/* 自定义开发服务器不经过 Vite 的 HTML 转换，这里补上 HMR 客户端。 */}
        {import.meta.env.DEV ? <script type="module" src="/@vite/client" /> : null}
        <Meta />
        <Links />
      </head>
      <body className="bg-bg">
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  const { topics } = useLoaderData<typeof loader>();
  const { pathname } = useLocation();

  // 后台有自己的左侧栏和手机顶栏，不再套一层站点外壳。
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return <Outlet />;

  return (
    <SiteShell topics={topics}>
      <Outlet />
    </SiteShell>
  );
}
