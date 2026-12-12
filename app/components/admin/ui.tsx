import type { ReactNode, SelectHTMLAttributes } from "react";
import { Link } from "react-router";

// 后台的公共部件：页面框、卡片、统计块、表格、按钮和表单控件。
// 改编自 LumenBrief（提交 e0a573d）的 features/admin/ui.tsx。
// Copyright (c) 2026 数字生命卡兹克，MIT 许可见 LICENSE。

/** 每个后台页面的外框：标题、说明、右侧操作区，统一内边距和最大宽度。 */
export function AdminPage({
  title,
  subtitle,
  actions,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[1320px] px-4 pb-24 pt-6 sm:px-6 lg:px-8 lg:pt-8">
      <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-ink sm:text-[24px]">{title}</h1>
          {subtitle && <p className="mt-1 text-[13.5px] leading-relaxed text-ink-3">{subtitle}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

/** 一块带细边框的面板；标题行右侧可以放操作或说明。 */
export function Card({
  title,
  right,
  children,
  className = "",
  pad = true,
}: {
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  pad?: boolean;
}) {
  return (
    <section className={`rounded-panel bg-surface ring-1 ring-line ${className}`}>
      {(title || right) && (
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 className="text-[14px] font-semibold text-ink">{title}</h2>
          {right && <div className="flex items-center gap-2 text-[12.5px] text-ink-3">{right}</div>}
        </div>
      )}
      <div className={pad ? "p-4" : ""}>{children}</div>
    </section>
  );
}

/** 后台顶部的数字块；tone 只影响数值颜色。 */
export function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "ok" | "warn" | "bad";
}) {
  const color = tone === "bad" ? "text-hot" : tone === "warn" ? "text-amber" : tone === "ok" ? "text-ok" : "text-ink";
  return (
    <div className="rounded-panel bg-surface px-4 py-3.5 ring-1 ring-line">
      <div className="text-[12.5px] text-ink-3">{label}</div>
      <div className={`num mt-1 text-[22px] font-semibold tracking-tight ${color}`}>{value}</div>
      {hint && <div className="mt-0.5 text-[12px] text-ink-4">{hint}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-4 py-10 text-center text-[13px] text-ink-4">{children}</div>;
}

export interface Column<T> {
  key: string;
  label: ReactNode;
  render: (row: T) => ReactNode;
  className?: string;
  align?: "right";
}

/** 通用的后台表格；行多时在卡片里横向滚动，列可以右对齐数字。 */
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  empty = "暂无数据",
  onRowClick,
  dense,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string | number;
  empty?: ReactNode;
  onRowClick?: (row: T) => void;
  dense?: boolean;
}) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
        <thead>
          <tr className="border-b border-line text-[12px] text-ink-3">
            {columns.map((column) => (
              <th
                key={column.key}
                className={`whitespace-nowrap px-3 py-2 font-medium ${column.align === "right" ? "text-right" : ""} ${column.className ?? ""}`}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={`border-b border-line/70 last:border-0 ${onRowClick ? "cursor-pointer transition-colors hover:bg-bg-sunk/60" : ""}`}
            >
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={`${dense ? "py-1.5" : "py-2.5"} px-3 align-top text-ink-2 ${column.align === "right" ? "num text-right" : ""} ${column.className ?? ""}`}
                >
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type ButtonTone = "primary" | "secondary" | "danger" | "ghost";
const BTN: Record<ButtonTone, string> = {
  primary: "bg-ink text-bg hover:opacity-85",
  secondary: "bg-surface text-ink ring-1 ring-line-strong hover:bg-bg-sunk",
  danger: "bg-hot text-white hover:opacity-90",
  ghost: "text-ink-2 hover:bg-bg-sunk",
};

export function Button({
  tone = "secondary",
  size = "md",
  busy,
  children,
  className = "",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: ButtonTone;
  size?: "sm" | "md";
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium transition-[opacity,background-color,transform] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 ${
        size === "sm" ? "h-7 px-2.5 text-[12.5px]" : "h-9 px-3.5 text-[13.5px]"
      } ${BTN[tone]} ${className}`}
    >
      {busy && <span className="size-3 animate-spin rounded-full border-[1.5px] border-current border-r-transparent" />}
      {children}
    </button>
  );
}

export function ButtonLink({
  to,
  children,
  tone = "secondary",
  size = "md",
}: {
  to: string;
  children: ReactNode;
  tone?: ButtonTone;
  size?: "sm" | "md";
}) {
  return (
    <Link
      to={to}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium transition-[opacity,background-color] ${
        size === "sm" ? "h-7 px-2.5 text-[12.5px]" : "h-9 px-3.5 text-[13.5px]"
      } ${BTN[tone]}`}
    >
      {children}
    </Link>
  );
}

const INPUT =
  "w-full rounded-control bg-surface px-3 py-2 text-[13.5px] text-ink ring-1 ring-line-strong outline-none transition-shadow placeholder:text-ink-4 focus:ring-2 focus:ring-accent";

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12.5px] font-medium text-ink-2">{label}</span>
      <span className="[&>*]:w-full">{children}</span>
      {hint && <span className="mt-1 block text-[12px] text-ink-4">{hint}</span>}
    </label>
  );
}

export function Input(props: React.ComponentProps<"input">) {
  return <input {...props} className={`${INPUT} ${props.className ?? ""}`} />;
}

export function Textarea(props: React.ComponentProps<"textarea">) {
  return <textarea {...props} className={`${INPUT} min-h-[84px] resize-y leading-relaxed ${props.className ?? ""}`} />;
}

export function Select({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={`${INPUT} appearance-none pr-8 ${props.className ?? ""}`}>
      {children}
    </select>
  );
}

/** 后台卡片里的键值说明。 */
export function KV({ items }: { items: Array<[ReactNode, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-[13px]">
      {items.map(([key, value], index) => (
        <div key={index} className="contents">
          <dt className="text-ink-3">{key}</dt>
          <dd className="min-w-0 break-words text-ink-2">{value ?? <span className="text-ink-4">—</span>}</dd>
        </div>
      ))}
    </dl>
  );
}
