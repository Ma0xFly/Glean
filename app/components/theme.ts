import { useSyncExternalStore } from "react";

// 主题选择只存在浏览器里：键名和取值一旦有数据就不能改，否则刷新后读不到。
// 改编自 LumenBrief（提交 e0a573d）的主题做法。Copyright (c) 2026 数字生命卡兹克，MIT 许可见 LICENSE。

export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "glean-theme";

const THEME_COLORS: Record<Theme, string> = { light: "#faf9f6", dark: "#13191c" };

const CHANGE_EVENT = "glean-theme-change";

/** 读取浏览器里保存的选择；没有保存过或存储不可用时返回 null（跟随系统）。 */
export function getThemePreference(): Theme | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

export function setThemePreference(theme: Theme | null): void {
  try {
    if (theme === null) window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // 隐私模式等存储失败时，本次页面仍按新主题显示，只是刷新后不保留。
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function systemTheme(): Theme {
  if (typeof window === "undefined" || !window.matchMedia) return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolvedTheme(preference: Theme | null): Theme {
  return preference ?? systemTheme();
}

/** 把主题写到 <html data-theme>，并同步浏览器主题色（移动端地址栏）。 */
export function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-theme", theme);
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = THEME_COLORS[theme];
  }
}

function subscribeTheme(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY || event.key === null) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function subscribeSystem(onChange: () => void): () => void {
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** 当前保存的偏好；服务端返回 null，水合完成后才读浏览器存储。 */
export function useThemePreference(): Theme | null {
  return useSyncExternalStore(subscribeTheme, getThemePreference, () => null);
}

/** 系统的深浅色；服务端先按浅色渲染，水合后校正。 */
export function useSystemTheme(): Theme {
  return useSyncExternalStore(subscribeSystem, systemTheme, () => "light");
}

// 首帧之前就把主题写到 <html> 上，避免暗色用户看到一闪而过的浅色。
// root.tsx 把这段内联在 <head> 里；不能用模块导入，因为它必须赶在样式表绘制前执行。
export const APPEARANCE_BOOT_SCRIPT = `(function(){var t;try{t=localStorage.getItem('${THEME_STORAGE_KEY}');if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}}catch(e){t='light'}document.documentElement.setAttribute('data-theme',t);try{var c=t==='dark'?'${THEME_COLORS.dark}':'${THEME_COLORS.light}';document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.setAttribute('content',c)})}catch(e){}})();`;
