// 改编自 LumenBrief（提交 e0a573d）的通用按钮样式。Copyright (c) 2026 数字生命卡兹克，MIT 许可见 LICENSE。

type Variant = "primary" | "secondary";
const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-accent-contrast hover:bg-accent-ink disabled:opacity-45",
  secondary:
    "border border-line-strong bg-surface text-ink-2 hover:border-ink-4 hover:text-ink disabled:opacity-50",
};

type Size = "md" | "lg";
const SIZES: Record<Size, string> = { md: "h-9 px-4 text-[13.5px]", lg: "h-11 px-5 text-[14.5px]" };

/** 胶囊按钮的类名，给看起来像按钮的链接用。 */
export function buttonClass(variant: Variant = "secondary", size: Size = "md"): string {
  return `inline-flex items-center justify-center gap-1.5 rounded-full font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.98] ${SIZES[size]} ${VARIANTS[variant]}`;
}

/** 更安静的次要操作按钮：折叠入口里的 👍/👎 等，和主操作区分开。 */
export const quietButtonClass =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface px-3 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-ink-4 hover:text-ink active:scale-[0.98]";
