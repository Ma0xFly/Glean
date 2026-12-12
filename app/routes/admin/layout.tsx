import { Link, NavLink, Outlet } from "react-router";

// 后台的公共框架：三个入口在这里列全，各页面的内容分别由后续 ticket 填充。
// 单用户、只绑定本机地址，所以后台不做登录。
const entries = [
  { to: "/admin/config", label: "主题、标签与关键词" },
  { to: "/admin/rules", label: "屏蔽规则" },
  { to: "/admin/runs", label: "运行状态" },
];

export default function AdminLayout() {
  return (
    <main>
      <nav>
        <Link to="/">首页</Link>
        {entries.map((entry) => (
          <NavLink key={entry.to} to={entry.to}>
            {entry.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </main>
  );
}
