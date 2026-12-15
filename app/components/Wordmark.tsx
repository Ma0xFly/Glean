import type { ReactNode } from "react";

// 品牌标志：选定的 G+四角星图标（原图 docs/brand/logo-source.png，派生尺寸在 public/icons/ 和 public/ 下）。
// 用 PNG 而不是内联 SVG，因为图标是带光影的渲染图；圆角已在生成时裁好。
export function GleanMark({ className = "" }: { className?: string }) {
  return <img src="/icons/icon-128.png" alt="" aria-hidden="true" draggable={false} className={className} />;
}

export function Wordmark({ children = "Glean" }: { children?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <GleanMark className="size-6 shrink-0" />
      <span className="text-[16px] font-semibold tracking-tight text-ink">{children}</span>
    </span>
  );
}
