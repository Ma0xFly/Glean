import { createContext, useContext } from "react";
import type { ColorSchemeName } from "react-native";

// 语义色与网页端保持一致；组件只从 token 取色，深浅切换集中在 themeForScheme。
export interface ThemeColors {
  bg: string;
  card: string;
  text: string;
  muted: string;
  line: string;
  accent: string;
  readBg: string;
  readText: string;
  accentSoft: string;
  danger: string;
}

export const lightColors: ThemeColors = {
  bg: "#faf9f6",
  card: "#ffffff",
  text: "#202a30",
  muted: "#5b6a70",
  line: "#e6e1d7",
  accent: "#176b75",
  readBg: "#f0ede4",
  readText: "#202a30",
  accentSoft: "rgba(23, 107, 117, 0.08)",
  danger: "#b42318",
};

export const darkColors: ThemeColors = {
  bg: "#13191c",
  card: "#1a2226",
  text: "#e7eceb",
  muted: "#9aaaaa",
  line: "#2a353a",
  accent: "#12ccd8",
  readBg: "#0f1619",
  readText: "#b3bfbf",
  accentSoft: "rgba(18, 204, 216, 0.12)",
  danger: "#ff8a7a",
};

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
