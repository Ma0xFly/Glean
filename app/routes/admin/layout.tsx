import { Link, NavLink, Outlet, useLocation, useNavigation } from "react-router";
import { NavigationProgress } from "../../components/shell/SiteShell";
import { ThemeSwitch } from "../../components/shell/ThemeSwitch";
import { GleanMark } from "../../components/Wordmark";

// 后台的公共框架：桌面是左侧栏，窄屏是顶部标题加一排可横向滚动的入口。
// 单用户、只绑定本机地址，所以后台不做登录，也不显示账号区。
// 布局做法改编自 LumenBrief（提交 e0a573d）的后台布局；Copyright (c) 2026 数字生命卡兹克，MIT 许可见 LICENSE。

interface NavEntry {
  to: string;
  label: string;
  /** 页面上方分组的小标题；同一组的入口放在一起。 */
  group: string;
}

const ENTRIES: NavEntry[] = [
  { to: "/admin/config", label: "主题、标签与关键词", group: "配置" },
  { to: "/admin/rules", label: "屏蔽规则", group: "筛选" },
  { to: "/admin/model", label: "模型判断", group: "筛选" },
  { to: "/admin/runs", label: "运行状态", group: "采集" },
];

const GROUPS = ["配置", "筛选", "采集"] as const;

const ITEM_BASE =
  "relative flex items-center justify-between rounded-control px-3 py-[7px] text-[13.5px] transition-colors";

function NavItem({ entry }: { entry: NavEntry }) {
  return (
    <NavLink to={entry.to} className="block">
      {({ isActive }) => (
        <span
          className={`${ITEM_BASE} ${
            isActive
              ? "bg-surface font-medium text-ink shadow-[var(--shadow-card)] ring-1 ring-line"
              : "text-ink-3 hover:text-ink"
          }`}
        >
          {entry.label}
        </span>
      )}
    </NavLink>
  );
}

export default function AdminLayout() {
  const location = useLocation();
  const navigation = useNavigation();

  return (
    <div className="flex min-h-dvh bg-bg">
      <NavigationProgress active={navigation.state === "loading"} />
      <aside className="sticky top-0 hidden h-dvh w-[216px] shrink-0 flex-col border-r border-line bg-bg-sunk/50 px-3 py-4 lg:flex">
        <Link to="/" className="mb-5 flex items-center gap-2 px-2" title="回到首页">
          <GleanMark className="size-6 text-accent" />
          <span className="text-[15px] font-semibold tracking-tight text-ink">Glean 后台</span>
        </Link>
        <nav aria-label="后台导航" className="scrollbar-thin flex-1 space-y-4 overflow-y-auto">
          {GROUPS.map((group) => (
            <div key={group}>
              <div className="mb-1 px-3 text-[11.5px] font-medium tracking-wide text-ink-4">{group}</div>
              <div className="space-y-0.5">
                {ENTRIES.filter((entry) => entry.group === group).map((entry) => (
                  <NavItem key={entry.to} entry={entry} />
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-line px-2 pt-3">
          <Link to="/" className="text-[12.5px] text-ink-3 hover:text-ink">
            回到首页
          </Link>
          <ThemeSwitch />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur lg:hidden">
          <div className="flex items-center justify-between gap-2 px-4 pt-3">
            <Link to="/" className="flex items-center gap-2" title="回到首页">
              <GleanMark className="size-5 text-accent" />
              <span className="text-[14px] font-semibold text-ink">Glean 后台</span>
            </Link>
            <ThemeSwitch />
          </div>
          <nav aria-label="后台导航" className="scrollbar-none flex gap-1 overflow-x-auto px-3 py-2">
            {ENTRIES.map((entry) => {
              const active = location.pathname === entry.to || location.pathname.startsWith(`${entry.to}/`);
              return (
                <NavLink
                  key={entry.to}
                  to={entry.to}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[13px] ${
                    active ? "bg-ink text-bg" : "text-ink-3"
                  }`}
                >
                  {entry.label}
                </NavLink>
              );
            })}
          </nav>
        </header>
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
