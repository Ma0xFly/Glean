import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { getDatabase } from "../../../src/server/database.ts";
import type { CollectionRunRecord } from "../../../src/server/runs.ts";
import { readCollectionRuns } from "../../../src/server/runs.ts";
import { AdminPage, Card, DataTable, Stat } from "../../components/admin/ui";
import { Badge } from "../../components/ui/Badge";
import { formatBeijingTime, sourceLabel } from "../feed-view";

export const meta: MetaFunction = () => [{ title: "运行状态 · Glean 后台" }];

export async function loader() {
  return { runs: readCollectionRuns(getDatabase()) };
}

const STATUS_LABELS: Record<CollectionRunRecord["status"], string> = {
  running: "进行中",
  succeeded: "成功",
  failed: "失败",
};

const TONE: Record<CollectionRunRecord["status"], "ok" | "hot" | "amber"> = {
  succeeded: "ok",
  failed: "hot",
  running: "amber",
};

export default function AdminRuns() {
  const { runs } = useLoaderData<typeof loader>();

  const running = runs.filter((entry) => entry.run?.status === "running").length;
  const succeeded = runs.filter((entry) => entry.run?.status === "succeeded").length;
  const failed = runs.filter((entry) => entry.run?.status === "failed").length;
  const received = runs.reduce((sum, entry) => sum + (entry.run?.receivedCount ?? 0), 0);
  const inserted = runs.reduce((sum, entry) => sum + (entry.run?.insertedCount ?? 0), 0);

  return (
    <AdminPage
      title="运行状态"
      subtitle="每个信源最近一轮采集的时间、结果和条目数量。手动添加不是一轮采集，只在有记录时显示。"
    >
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="进行中"
          value={running}
          tone={running > 0 ? "warn" : undefined}
          hint={running > 0 ? "采集脚本正在推送" : "当前没有进行中的采集"}
        />
        <Stat label="最近成功" value={succeeded} tone={succeeded > 0 ? "ok" : undefined} hint="按每个信源最近一轮计" />
        <Stat label="最近失败" value={failed} tone={failed > 0 ? "bad" : "ok"} hint="错误信息见下表" />
        <Stat label="最近一轮入库" value={inserted} hint={`共收到 ${received} 条`} />
      </div>

      <Card title="各信源最近一轮" pad={false}>
        <DataTable
          rows={runs}
          rowKey={(entry) => entry.source}
          empty="还没有采集记录"
          columns={[
            {
              key: "source",
              label: "信源",
              render: (entry) => <span className="whitespace-nowrap font-medium text-ink">{sourceLabel(entry.source)}</span>,
            },
            {
              key: "status",
              label: "状态",
              render: (entry) =>
                entry.run ? (
                  <Badge tone={TONE[entry.run.status]} dot>
                    {STATUS_LABELS[entry.run.status]}
                  </Badge>
                ) : (
                  <Badge tone="neutral">还没有记录</Badge>
                ),
            },
            {
              key: "started",
              label: "开始时间",
              render: (entry) => (
                <span className="mono whitespace-nowrap text-[12.5px]">
                  {formatBeijingTime(entry.run?.startedAt ?? null) ?? "—"}
                </span>
              ),
            },
            {
              key: "finished",
              label: "结束时间",
              render: (entry) => (
                <span className="mono whitespace-nowrap text-[12.5px]">
                  {formatBeijingTime(entry.run?.finishedAt ?? null) ??
                    (entry.run?.status === "running" ? "进行中" : "—")}
                </span>
              ),
            },
            {
              key: "received",
              label: "收到",
              align: "right",
              render: (entry) => (entry.run ? `${entry.run.receivedCount} 条` : "—"),
            },
            {
              key: "inserted",
              label: "入库",
              align: "right",
              render: (entry) => (entry.run ? `${entry.run.insertedCount} 条` : "—"),
            },
            {
              key: "error",
              label: "错误",
              render: (entry) =>
                entry.run?.error ? (
                  <span className="line-clamp-2 max-w-[360px] text-[12.5px] text-hot" title={entry.run.error}>
                    {entry.run.error}
                  </span>
                ) : (
                  <span className="text-ink-4">—</span>
                ),
            },
          ]}
        />
      </Card>

      <p className="mt-4 text-[12px] leading-relaxed text-ink-4">
        时间按北京时间显示。收到条目包含重复推送和被屏蔽的条目；入库条目是实际新增到库里的数量。
      </p>
    </AdminPage>
  );
}
