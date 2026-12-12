import type { MetaFunction } from "react-router";
import { AdminPage, Card } from "../../components/admin/ui";
import { Badge } from "../../components/ui/Badge";

// 占位页：屏蔽规则和例外规则的增删改由 ticket 06 填充，这里只套后台样式。
export const meta: MetaFunction = () => [{ title: "屏蔽规则 · Glean 后台" }];

export default function AdminRules() {
  return (
    <AdminPage title="屏蔽规则" subtitle="命中即丢弃条目的规则，以及让条目继续往下走的例外规则。">
      <Card title="规则列表" right={<Badge tone="amber">建设中</Badge>}>
        <p className="text-[13.5px] leading-relaxed text-ink-3">
          这里会列出屏蔽规则和例外规则，并支持新增、修改和停用。现在还没有接入数据。
        </p>
      </Card>
    </AdminPage>
  );
}
