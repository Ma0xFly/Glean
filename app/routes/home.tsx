import type { MetaFunction } from "react-router";

export const meta: MetaFunction = () => [
  { title: "Glean" },
  { name: "description", content: "个人情报站" },
];

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6 py-16">
      <p className="text-xs font-medium tracking-[0.24em] text-[color:var(--muted)] uppercase">Glean</p>
      <h1 className="text-3xl font-semibold tracking-tight">个人情报站</h1>
      <p className="text-[color:var(--muted)]">
        服务端骨架已就绪。新料、配置和条目详情会在之后的阶段长出来。
      </p>
      <dl className="grid gap-3 border-t border-[color:var(--line)] pt-6 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-[color:var(--muted)]">运行状态</dt>
          <dd>正常</dd>
        </div>
        <div>
          <dt className="text-[color:var(--muted)]">健康检查</dt>
          <dd>
            <code className="rounded bg-[color:var(--surface)] px-1.5 py-0.5">GET /health</code>
          </dd>
        </div>
      </dl>
    </main>
  );
}
