import { useEffect, useState, type ReactNode } from "react";
import { IconMoon, IconSun } from "../icons";
import {
  applyTheme,
  setThemePreference,
  useSystemTheme,
  useThemePreference,
  type Theme,
} from "../theme";

// 浅色 / 深色两档切换，选择经 theme.ts 存进 localStorage，刷新后由 <head> 里的内联脚本恢复。
// 改编自 LumenBrief（提交 e0a573d）的 ThemeSwitch。Copyright (c) 2026 数字生命卡兹克，MIT 许可见 LICENSE。

const OPTIONS: Array<{ key: Theme; label: string; icon: ReactNode }> = [
  { key: "light", label: "浅色", icon: <IconSun size={14} /> },
  { key: "dark", label: "深色", icon: <IconMoon size={14} /> },
];

export function ThemeSwitch({ className = "" }: { className?: string }) {
  const preference = useThemePreference();
  const system = useSystemTheme();
  // 服务端不知道浏览器里的选择；水合完成后才显示真实状态，避免首屏标签和实际主题不一致。
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const current: Theme = mounted ? (preference ?? system) : "light";
  const index = OPTIONS.findIndex((option) => option.key === current);

  // 跟随系统时系统换色（或另一个标签页改了选择）要跟着页面一起改。
  useEffect(() => {
    if (mounted) applyTheme(preference ?? system);
  }, [mounted, preference, system]);

  const choose = (key: Theme) => {
    if (key === current) return;
    const apply = () => {
      setThemePreference(key);
      applyTheme(key);
    };
    const doc = document as Document & { startViewTransition?: (callback: () => void) => unknown };
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (doc.startViewTransition && !reducedMotion) doc.startViewTransition(apply);
    else apply();
  };

  return (
    <div
      role="radiogroup"
      aria-label="主题"
      className={`relative grid h-[34px] w-[64px] grid-cols-2 rounded-full border border-line bg-bg-sunk p-[3px] ${className}`}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-[3px] left-[3px] w-[calc((100%-6px)/2)] rounded-full border border-line bg-surface shadow-[var(--shadow-card)] transition-transform duration-200 ease-[var(--ease-out-quart)]"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {OPTIONS.map((option) => (
        <button
          key={option.key}
          type="button"
          role="radio"
          aria-checked={current === option.key}
          title={option.label}
          onClick={() => choose(option.key)}
          className={`relative z-10 flex items-center justify-center rounded-full transition-colors duration-150 ${
            current === option.key ? "text-ink" : "text-ink-4 hover:text-ink-2"
          }`}
        >
          {option.icon}
          <span className="sr-only">{option.label}</span>
        </button>
      ))}
    </div>
  );
}
