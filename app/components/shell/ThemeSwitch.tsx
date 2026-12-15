import { useEffect, useState, type ReactNode } from "react";
import { IconMonitor, IconMoon, IconSun } from "../icons";
import {
  applyTheme,
  setThemePreference,
  useSystemTheme,
  useThemePreference,
  type Theme,
} from "../theme";

// 自动（跟随系统）/ 浅色 / 深色三档切换；只有明确选了浅色或深色才写 localStorage，
// 没存偏好时按系统外观显示，刷新后由 <head> 里的内联脚本恢复。
// 改编自 LumenBrief（提交 e0a573d）的 ThemeSwitch。Copyright (c) 2026 数字生命卡兹克，MIT 许可见 LICENSE。

type ThemeOption = Theme | "auto";

const OPTIONS: Array<{ key: ThemeOption; label: string; icon: ReactNode }> = [
  { key: "auto", label: "自动（跟随系统）", icon: <IconMonitor size={14} /> },
  { key: "light", label: "浅色", icon: <IconSun size={14} /> },
  { key: "dark", label: "深色", icon: <IconMoon size={14} /> },
];

export function ThemeSwitch({ className = "" }: { className?: string }) {
  const preference = useThemePreference();
  const system = useSystemTheme();
  // 服务端不知道浏览器里的选择和系统外观；水合前固定显示「自动」，与 SSR 一致，避免首屏闪错档位。
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const selected: ThemeOption = mounted ? (preference ?? "auto") : "auto";
  const index = OPTIONS.findIndex((option) => option.key === selected);

  // 跟随系统时系统换色（或另一个标签页改了选择）要跟着页面一起改。
  useEffect(() => {
    if (mounted) applyTheme(preference ?? system);
  }, [mounted, preference, system]);

  const choose = (key: ThemeOption) => {
    if (key === selected) return;
    const apply = () => {
      if (key === "auto") {
        setThemePreference(null);
        // 清掉偏好后立即按当前系统上色，不用等订阅回调再刷一帧。
        applyTheme(system);
      } else {
        setThemePreference(key);
        applyTheme(key);
      }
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
      className={`relative grid h-[34px] w-[96px] grid-cols-3 rounded-full border border-line bg-bg-sunk p-[3px] ${className}`}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-[3px] left-[3px] w-[calc((100%-6px)/3)] rounded-full border border-line bg-surface shadow-[var(--shadow-card)] transition-transform duration-200 ease-[var(--ease-out-quart)]"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {OPTIONS.map((option) => (
        <button
          key={option.key}
          type="button"
          role="radio"
          aria-checked={selected === option.key}
          aria-label={option.label}
          title={option.label}
          onClick={() => choose(option.key)}
          className={`relative z-10 flex items-center justify-center rounded-full transition-colors duration-150 ${
            selected === option.key ? "text-ink" : "text-ink-4 hover:text-ink-2"
          }`}
        >
          {option.icon}
          <span className="sr-only">{option.label}</span>
        </button>
      ))}
    </div>
  );
}
