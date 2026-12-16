import type { ReactNode } from "react";
import { isRouteErrorResponse, Links, Link, Meta, Outlet, Scripts, ScrollRestoration, useLoaderData, useLocation, useRouteError } from "react-router";
import { getDatabase } from "../src/server/database.ts";
import { readFeedTopics } from "../src/server/feed.ts";
import { SiteShell } from "./components/shell/SiteShell";
import { buttonClass } from "./components/ui/Controls";
import { EmptyState } from "./components/ui/Page";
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

/** 根路由兜底错误页：任何 loader/组件抛错时也给出插画、说明和回首页入口，而不是空白页。 */
export function ErrorBoundary() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <main id="main" className="mx-auto flex min-h-dvh w-full max-w-[560px] items-center px-4 py-10">
      <div className="card w-full">
        <EmptyState
          eyebrow={notFound ? "404" : "出错了"}
          title={notFound ? "页面不存在" : "页面没能打开"}
          action={
            <Link to="/" reloadDocument className={buttonClass("primary")}>
              回到首页
            </Link>
          }
        >
          {notFound ? "地址可能写错了，或者内容已经被移除。" : "稍后再试，或者回到首页看看情报。"}
        </EmptyState>
      </div>
    </main>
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
