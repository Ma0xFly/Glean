import type { MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { getDatabase } from "../../../src/server/database.ts";
import type { CollectionRunRecord, CollectionRunSource } from "../../../src/server/runs.ts";
import { readCollectionRuns } from "../../../src/server/runs.ts";
import { AdminPage, Card, Empty, KV } from "../../components/admin/ui";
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

function RunCard({ source, run }: { source: CollectionRunSource; run: CollectionRunRecord | null }) {
  const startedAt = run ? formatBeijingTime(run.startedAt) : null;
  const finishedAt = run ? formatBeijingTime(run.finishedAt) : null;
  const tone = run?.status === "succeeded" ? "ok" : run?.status === "failed" ? "hot" : "amber";

  return (
    <Card title={sourceLabel(source)} right={run ? <Badge tone={tone} dot>{STATUS_LABELS[run.status]}</Badge> : undefined}>
      {!run ? (
        <Empty>还没有运行记录</Empty>
      ) : (
        <div className="space-y-4">
          <KV
            items={[
              ["开始时间", startedAt ? `${startedAt}（北京时间）` : "时间无法解析"],
              ["结束时间", finishedAt ? `${finishedAt}（北京时间）` : run.status === "running" ? "进行中" : "—"],
              ["收到条目", `${run.receivedCount} 条`],
              ["入库条目", `${run.insertedCount} 条`],
            ]}
          />
          {run.error ? (
            <p className="whitespace-pre-wrap break-words rounded-control bg-hot-soft px-3 py-2 text-[12.5px] leading-relaxed text-hot">
              错误：{run.error}
            </p>
          ) : null}
        </div>
      )}
    </Card>
  );
}

export default function AdminRuns() {
  const { runs } = useLoaderData<typeof loader>();

  return (
    <AdminPage title="运行状态" subtitle="每个信源最近一轮采集的时间、结果和条目数量。手动添加不是一轮采集，只在有记录时显示。">
      <div className="grid gap-4 md:grid-cols-2">
        {runs.map((entry) => (
          <RunCard key={entry.source} source={entry.source} run={entry.run} />
        ))}
      </div>
    </AdminPage>
  );
}
