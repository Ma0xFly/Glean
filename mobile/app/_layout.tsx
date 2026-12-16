import { router } from "expo-router";
import { Stack } from "expo-router/stack";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo } from "react";
import { useColorScheme } from "react-native";
import { setUnauthorizedHandler } from "../src/api";
import { ThemeContext, themeForScheme, useTheme } from "../src/theme";

function RootNavigator() {
  const { isDark, colors } = useTheme();

  useEffect(() => {
    // 任意带鉴权的接口返回 401，api 层清掉令牌后统一回登录页。
    setUnauthorizedHandler(() => router.replace("/login"));
    return () => setUnauthorizedHandler(null);
  }, []);

  return (
    <>
      <StatusBar style={isDark ? "light" : "dark"} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Screen name="login" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="item/[id]" />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  const scheme = useColorScheme();
  const theme = useMemo(() => themeForScheme(scheme), [scheme]);

  return (
    <ThemeContext.Provider value={theme}>
      <RootNavigator />
    </ThemeContext.Provider>
  );
}
