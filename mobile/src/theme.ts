import { createContext, useContext } from "react";
import type { ColorSchemeName } from "react-native";

// 语义色与网页端 app.css 的 token 保持一致（颜色/圆角/字号）；组件只从 token 取值，
// 深浅切换集中在 themeForScheme，避免 App 和 Web 各维护一套近似色。
export interface ThemeColors {
  bg: string;
  card: string;
  text: string;
  muted: string;
  ink2: string;
  ink3: string;
  ink4: string;
  line: string;
  lineStrong: string;
  accent: string;
  accentSoft: string;
  readBg: string;
  readBgHover: string;
  readText: string;
  danger: string;
  ok: string;
}

export const lightColors: ThemeColors = {
  bg: "#faf9f6",
  card: "#ffffff",
  text: "#202a30",
  muted: "#59656b",
  ink2: "#303c42",
  ink3: "#59656b",
  ink4: "#606c71",
  line: "#dfe4e1",
  lineStrong: "#d1d9d5",
  accent: "#176b75",
  readBg: "#f0ede4",
  readBgHover: "#e9e5da",
  readText: "#202a30",
  accentSoft: "rgba(23, 107, 117, 0.08)",
  danger: "#b3402a",
  ok: "#2f7d5c",
};

export const darkColors: ThemeColors = {
  bg: "#13191c",
  card: "#1a2226",
  text: "#e7eceb",
  muted: "#a5b0b3",
  ink2: "#d2dada",
  ink3: "#a5b0b3",
  ink4: "#89979d",
  line: "rgba(255, 255, 255, 0.08)",
  lineStrong: "rgba(255, 255, 255, 0.12)",
  accent: "#12ccd8",
  readBg: "#0f1619",
  readBgHover: "#162024",
  readText: "#b3bfbf",
  accentSoft: "rgba(18, 204, 216, 0.12)",
  danger: "#d86a52",
  ok: "#5fc79a",
};

/** 与 Web app.css 的 --radius-* 同值。 */
export const radii = {
  mark: 5,
  control: 8,
  tile: 10,
  card: 12,
  panel: 14,
  sheet: 16,
  pill: 999,
} as const;

/** 与 Web 卡片/正文的字号层级同值。 */
export const fontSizes = {
  meta: 12,
  body: 14,
  title: 17,
  heading: 24,
} as const;
export interface Theme {
  isDark: boolean;
  colors: ThemeColors;
}

export function themeForScheme(scheme: ColorSchemeName | null): Theme {
  const isDark = scheme === "dark";
  return { isDark, colors: isDark ? darkColors : lightColors };
}

// 没有 Provider 时退回浅色，避免测试或异常挂载路径拿不到颜色。
export const ThemeContext = createContext<Theme>({ isDark: false, colors: lightColors });

export function useTheme(): Theme {
  return useContext(ThemeContext);
}
