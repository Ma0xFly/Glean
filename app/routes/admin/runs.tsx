import type { MetaFunction } from "react-router";
import { AdminPage, Card } from "../../components/admin/ui";
import { Badge } from "../../components/ui/Badge";

// 占位页：采集运行状态由 ticket 08 填充，这里只套后台样式。
export const meta: MetaFunction = () => [{ title: "运行状态 · Glean 后台" }];

export default function AdminRuns() {
  return (
    <AdminPage title="运行状态" subtitle="采集脚本最近一次推送的结果、条目数量和失败原因。">
      <Card title="采集记录" right={<Badge tone="amber">建设中</Badge>}>
        <p className="text-[13.5px] leading-relaxed text-ink-3">
          这里会按信源显示最近一次采集的时间、收到的条目数和错误。现在还没有接入数据。
        </p>
      </Card>
    </AdminPage>
  );
}
