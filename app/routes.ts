import { type RouteConfig, index, layout, route } from "@react-router/dev/routes";

// 路由表由统筹者统一维护：新增页面先在这里登记，各 ticket 只填充自己的页面文件。
export default [
  index("routes/home.tsx"),
  route("submit", "routes/submit.tsx"),
  route("worth", "routes/worth.tsx"),
  route("saved", "routes/saved.tsx"),
  route("rejected", "routes/rejected.tsx"),
  route("items/:id", "routes/item.tsx"),
  layout("routes/admin/layout.tsx", [
    route("admin/config", "routes/admin/config.tsx"),
    route("admin/rules", "routes/admin/rules.tsx"),
    route("admin/model", "routes/admin/model.tsx"),
    route("admin/runs", "routes/admin/runs.tsx"),
  ]),
] satisfies RouteConfig;
