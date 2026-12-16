import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigation } from "react-router";
import type { FeedTopic } from "../../../src/server/feed.ts";
import {
  IconArchive,
  IconBookmark,
  IconChevronLeft,
  IconFilter,
  IconList,
  IconMonitor,
  IconPlus,
  IconSearch,
  IconStar,
} from "../icons";
import { Wordmark } from "../Wordmark";
import { ThemeSwitch } from "./ThemeSwitch";

// 外壳照 LumenBrief（提交 e0a573d）的 root.tsx 和 components/shell/ 做：
// 桌面是左侧栏加宽主栏，手机是顶栏加底部标签栏，导航时顶部一条进度线。
// 与参考不同的是侧栏里直接列出 Glean 的主题，点主题即筛选情报。

interface NavEntry {
  to: string;
  label: string;
  /** 底部标签栏空间小，可以用更短的名字。 */
  tabLabel?: string;
  icon: (props: { size?: number }) => ReactNode;
  end?: boolean;
}

const NAV: Record<"feed" | "worth" | "saved" | "rejected" | "submit" | "admin", NavEntry> = {
  feed: { to: "/", label: "情报", icon: IconList, end: true },
  worth: { to: "/worth", label: "精选", icon: IconStar },
  saved: { to: "/saved", label: "稍后读", icon: IconBookmark },
  rejected: { to: "/rejected", label: "落选", icon: IconArchive },
  submit: { to: "/submit", label: "手动添加", tabLabel: "添加", icon: IconPlus },
  admin: { to: "/admin/config", label: "后台", icon: IconMonitor },
};

const navItemClass = (active: boolean) =>
  `flex h-9 items-center gap-2.5 rounded-control px-2.5 text-[13.5px] transition-colors duration-150 ${
    active
      ? "bg-accent-soft font-semibold text-ink"
      : "font-medium text-ink-3 hover:bg-bg-sunk hover:text-ink"
  }`;

/** 导航进行中的细线；150ms 内的跳转不闪一下。 */
export function NavigationProgress({ active }: { active: boolean }) {
  const [visible, setVisible] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (active) timer.current = window.setTimeout(() => setVisible(true), 150);
    else {
      window.clearTimeout(timer.current ?? undefined);
      setVisible(false);
    }
    return () => {
      window.clearTimeout(timer.current ?? undefined);
    };
  }, [active]);

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-[2px] overflow-hidden" aria-hidden="true">
      <div
        className="h-full origin-left bg-accent"
        style={{
          transform: `scaleX(${visible ? 0.85 : 0})`,
          opacity: visible ? 1 : 0,
          transition: visible
            ? "transform 2.4s cubic-bezier(0.1, 0.7, 0.2, 1), opacity 120ms"
            : "transform 200ms, opacity 300ms 120ms",
        }}
      />
    </div>
  );
}

function useTopicParam(): string | null {
  const { search } = useLocation();
  return new URLSearchParams(search).get("topicId");
}

/** 主题筛选只在三个列表页有意义；详情、手动添加等页面点主题回到情报页。 */
const LIST_PATHS = [NAV.feed.to, NAV.worth.to, NAV.rejected.to];

/**
 * 侧栏主题入口只改 topicId；同一页的其它收窄条件保留：搜索词三个列表页都带上，
 * 落选页的 reason/source 也是同一页的筛选，切主题时不能丢。
 */
function topicHref(basePath: string, search: string, topicId: number | null): string {
  const params = new URLSearchParams();
  const current = new URLSearchParams(search);
  if (basePath === NAV.rejected.to) {
    for (const key of ["reason", "source"]) {
      const value = current.get(key);
      if (value !== null && value !== "") params.set(key, value);
    }
  }
  const q = current.get("q");
  if (q !== null && q !== "") params.set("q", q);
  if (topicId !== null) params.set("topicId", String(topicId));
  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}

function SidebarLink({ entry }: { entry: NavEntry }) {
  const Icon = entry.icon;
  return (
    <NavLink to={entry.to} end={entry.end} prefetch="intent" viewTransition className={({ isActive }) => navItemClass(isActive)}>
      {({ isActive }) => (
        <>
          <span className={`flex w-[20px] shrink-0 justify-center ${isActive ? "text-accent" : ""}`}>
            <Icon size={16} />
          </span>
          <span className="min-w-0 truncate">{entry.label}</span>
        </>
      )}
    </NavLink>
  );
}

function Sidebar({ topics }: { topics: FeedTopic[] }) {
  const { pathname, search } = useLocation();
  const topicId = useTopicParam();
  const basePath = LIST_PATHS.includes(pathname) ? pathname : NAV.feed.to;
  const onListPage = basePath === pathname;
  const allTopics = onListPage && topicId === null;

  return (
    <aside className="sticky top-0 hidden h-dvh w-[184px] shrink-0 flex-col border-r border-line bg-surface/40 px-3 pb-3.5 pt-6 lg:flex">
      <Link to="/" className="mb-5 flex h-[50px] items-center px-1" aria-label="Glean 首页">
        <Wordmark />
      </Link>

      <nav className="scrollbar-thin -mx-1 flex-1 overflow-y-auto px-1" aria-label="主导航">
        <div>
          <div className="px-2.5 pb-1 pt-2 text-[11px] text-ink-4">浏览</div>
          <SidebarLink entry={NAV.feed} />
          <SidebarLink entry={NAV.worth} />
          <SidebarLink entry={NAV.saved} />
          <SidebarLink entry={NAV.rejected} />
        </div>

        <div>
          <div className="px-2.5 pb-1 pt-4 text-[11px] text-ink-4">主题</div>
          <div className="flex flex-col gap-0.5">
            <Link
              to={topicHref(basePath, search, null)}
              prefetch="intent"
              viewTransition
              aria-current={allTopics ? "page" : undefined}
              className={navItemClass(allTopics)}
            >
              <span className={`size-1.5 shrink-0 rounded-full ${allTopics ? "bg-accent" : "bg-line-strong"}`} aria-hidden="true" />
              <span className="min-w-0 truncate">全部</span>
            </Link>
            {topics.map((topic) => {
              const active = onListPage && topicId === String(topic.id);
              return (
                <Link
                  key={topic.id}
                  to={topicHref(basePath, search, topic.id)}
                  prefetch="intent"
                  viewTransition
                  aria-current={active ? "page" : undefined}
                  className={navItemClass(active)}
                >
                  <span className={`size-1.5 shrink-0 rounded-full ${active ? "bg-accent" : "bg-line-strong"}`} aria-hidden="true" />
                  <span className="min-w-0 truncate">{topic.name}</span>
                </Link>
              );
            })}
            {topics.length === 0 ? (
              <Link to="/admin/config" className="px-2.5 py-1.5 text-[12.5px] text-ink-4 hover:text-accent">
                去后台添加主题
              </Link>
            ) : null}
          </div>
        </div>

        <div>
          <div className="px-2.5 pb-1 pt-4 text-[11px] text-ink-4">收录</div>
          <SidebarLink entry={NAV.submit} />
        </div>
        <div>
          <div className="px-2.5 pb-1 pt-4 text-[11px] text-ink-4">管理</div>
          <SidebarLink entry={NAV.admin} />
        </div>
      </nav>

      <div className="mt-3 space-y-2.5 border-t border-line px-1 pt-3">
        <div className="flex justify-center">
          <ThemeSwitch />
        </div>
        <p className="px-1 text-center text-[10.5px] leading-relaxed text-ink-4">个人情报站 · 只在本机运行</p>
      </div>
    </aside>
  );
}

function TabBar() {
  return (
    <nav
      aria-label="底部导航"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden"
    >
      <div className="grid h-[54px] grid-cols-7">
        {Object.values(NAV).map((tab) => {
          const Icon = tab.icon;
          return (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.end}
              prefetch="intent"
              viewTransition
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-[2px] text-[10.5px] transition-colors ${
                  isActive ? "font-semibold text-accent" : "text-ink-3 active:text-ink"
                }`
              }
            >
              <Icon size={21} />
              <span>{tab.tabLabel ?? tab.label}</span>
            </NavLink>
          );
        })}
        <div className="flex items-center justify-center">
          <ThemeSwitch />
        </div>
      </div>
    </nav>
  );
}

export interface PhoneBarProps {
  back?: { to: string; label: string };
  title?: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
}

/** 手机顶栏：左边返回或站名，中间页面名，右边操作；桌面隐藏。 */
export function PhoneBar({ back, title, leading, actions }: PhoneBarProps) {
  return (
    <header className="bleed sticky top-0 z-40 bg-bg/85 backdrop-blur-xl backdrop-saturate-150 lg:hidden">
      <div className="grid h-[var(--bar-h)] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center">
        <div className="flex min-w-0 items-center">
          {back ? (
            <Link to={back.to} viewTransition className="flex h-11 min-w-11 items-center pl-1 pr-2 text-[15px] text-accent active:opacity-50">
              <IconChevronLeft size={24} />
              <span className="max-w-[7em] truncate">{back.label}</span>
            </Link>
          ) : (
            leading
          )}
        </div>
        <div className="flex min-w-0 max-w-[calc(100vw-168px)] justify-center px-1">
          {title ? <span className="truncate text-[15.5px] font-semibold text-ink">{title}</span> : null}
        </div>
        <div className="flex min-w-0 items-center justify-end">{actions}</div>
      </div>
    </header>
  );
}

/** 手机顶栏两个图标按钮共用的外形和选中圆点；只有图标和 aria 文案不同。 */
function BarButton({
  active,
  expanded,
  onClick,
  label,
  hasPopup,
  children,
}: {
  active: boolean;
  expanded: boolean;
  onClick: () => void;
  label: string;
  hasPopup?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-haspopup={hasPopup ? "dialog" : undefined}
      aria-expanded={expanded}
      onClick={onClick}
      className={`relative grid size-10 shrink-0 place-items-center rounded-full transition-colors active:bg-bg-sunk ${
        active ? "text-accent" : "text-ink-2"
      }`}
    >
      {children}
      {active ? <span className="absolute right-[7px] top-[7px] size-1.5 rounded-full bg-accent" aria-hidden="true" /> : null}
    </button>
  );
}

export function FilterBarButton({ active, expanded, onClick }: { active: boolean; expanded: boolean; onClick: () => void }) {
  return (
    <BarButton active={active} expanded={expanded} onClick={onClick} label={active ? "筛选（已选）" : "筛选"} hasPopup>
      <IconFilter size={20} />
    </BarButton>
  );
}

/** 手机顶栏的搜索入口；展开后输入框就排在顶栏下面，不另做底部面板。 */
export function SearchBarButton({ active, expanded, onClick }: { active: boolean; expanded: boolean; onClick: () => void }) {
  return (
    <BarButton active={active} expanded={expanded} onClick={onClick} label={active ? "搜索（已输入关键词）" : "搜索"}>
      <IconSearch size={20} />
    </BarButton>
  );
}


export function SiteShell({ topics, children }: { topics: FeedTopic[]; children: ReactNode }) {
  const navigation = useNavigation();

  return (
    <div className="min-h-dvh bg-bg">
      <NavigationProgress active={navigation.state === "loading"} />
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2 focus:text-ink"
      >
        跳到正文
      </a>
      <div className="flex">
        <Sidebar topics={topics} />
        <main
          id="main"
          className="min-w-0 flex-1 pb-[calc(74px+env(safe-area-inset-bottom))] pl-[var(--gutter-l)] pr-[var(--gutter-r)] lg:px-7 lg:pb-12 lg:pt-6"
        >
          <div className="mx-auto w-full max-w-[var(--page-max-wide)]">{children}</div>
        </main>
      </div>
      <TabBar />
    </div>
  );
}
