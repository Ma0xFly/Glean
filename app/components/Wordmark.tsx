import type { ReactNode } from "react";

/** Glean 自己的标志：圆角方框里一道横线，只是排版元素。 */
export function GleanMark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="3.5" y="3.5" width="17" height="17" rx="5" stroke="currentColor" strokeWidth="1.7" />
      <path d="M8 12h8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function Wordmark({ children = "Glean" }: { children?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <GleanMark className="size-6 text-accent" />
      <span className="text-[16px] font-semibold tracking-tight text-ink">{children}</span>
    </span>
  );
}
