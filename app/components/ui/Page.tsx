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

/** 空态/错误态共用的简单几何插画；内联 SVG 不增加请求，配色跟主题变量走。 */
export function EmptyIllustration({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 120 88"
      width="120"
      height="88"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="18" y="18" width="84" height="54" rx="10" fill="var(--surface)" stroke="var(--line)" strokeWidth="1.5" />
      <rect x="28" y="28" width="28" height="6" rx="3" fill="var(--accent)" opacity="0.8" />
      <rect x="28" y="41" width="52" height="5" rx="2.5" fill="var(--line-strong)" />
      <rect x="28" y="52" width="38" height="5" rx="2.5" fill="var(--line-strong)" />
      <circle cx="88" cy="62" r="10" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.5" />
      <path d="M84 62h8M88 58v8" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M10 70c8-4 13-3 20 0M90 14c7-3 13-3 19 0" stroke="var(--line)" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** 列表或卡片里的空状态：统一插画 + 标题 + 说明 + 主 CTA。 */
export function EmptyState({
  title,
  eyebrow,
  children,
  action,
}: {
  title: ReactNode;
  eyebrow?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <EmptyIllustration className="mb-4 max-w-full" />
      {eyebrow ? <p className="mb-1.5 text-[12px] font-semibold tracking-[0.2em] text-accent">{eyebrow}</p> : null}
      <div className="text-[15px] font-semibold text-ink-2">{title}</div>
      {children ? <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-ink-4">{children}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
