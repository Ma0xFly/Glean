import type { ReactNode } from "react";

// 改编自 LumenBrief（提交 e0a573d）的 Badge。Copyright (c) 2026 数字生命卡兹克，MIT 许可见 LICENSE。

type Tone = "accent" | "amber" | "hot" | "ok" | "neutral";

const TONES: Record<Tone, string> = {
  accent: "bg-accent-soft text-accent",
  amber: "bg-amber-soft text-amber-ink",
  hot: "bg-hot-soft text-hot",
  ok: "bg-ok-soft text-ok",
  neutral: "bg-bg-sunk text-ink-3 border border-line-soft",
};

/** 标题旁的小标签：状态、计数、主题名。 */
export function Badge({
  tone = "neutral",
  dot = false,
  children,
  className = "",
  title,
}: {
  tone?: Tone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[11px] font-medium leading-none ${TONES[tone]} ${className}`}
    >
      {dot && <span className="size-[5px] rounded-full bg-current" aria-hidden="true" />}
      {children}
    </span>
  );
}
