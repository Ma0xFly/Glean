import type { ReactNode } from "react";

// 改编自 LumenBrief（提交 e0a573d）的 Kicker。Copyright (c) 2026 数字生命卡兹克，MIT 许可见 LICENSE。

/** 强调色的小标题，前面带一道短横：首页的栏目名、后台的分组名。 */
export function Kicker({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`flex items-center gap-2.5 text-[12px] font-semibold tracking-[0.3em] text-accent ${className}`}>
      <span className="h-[2px] w-6 rounded-full bg-accent" aria-hidden="true" />
      {children}
    </div>
  );
}
