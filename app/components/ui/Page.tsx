import type { ReactNode } from "react";

// 阅读版式和空状态照 LumenBrief（提交 e0a573d）的 components/ui/Page.tsx 做：
// 条目详情是「主栏 + 侧栏」，手机端侧栏排到主栏后面。

export function ReadingLayout({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mx-auto grid max-w-[var(--page-max-reading)] gap-8 pb-14 pt-4 lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-10 lg:pt-0 2xl:grid-cols-[minmax(0,1fr)_330px]">
      <div className="min-w-0">{children}</div>
      {aside ? <aside className="min-w-0 space-y-5 lg:sticky lg:top-6 lg:self-start">{aside}</aside> : null}
    </div>
  );
}

/** 侧栏里的小节：一道细线、一个灰色小标题，再放内容。 */
export function RailSection({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-3.5">
      <h2 className="text-[12px] font-semibold text-ink-3">{title}</h2>
      <div className="mt-2.5">{children}</div>
    </section>
  );
}

/** 列表或卡片里的空状态。 */
export function EmptyState({ title, children, action }: { title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="text-[15px] font-semibold text-ink-2">{title}</div>
      {children ? <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-ink-4">{children}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
