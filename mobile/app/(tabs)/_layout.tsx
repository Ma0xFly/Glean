import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import type { ColorValue } from "react-native";
import { hasSession } from "../../src/api";
import { FEED_VIEW_COPY } from "../../src/feed-views";
import { useTheme } from "../../src/theme";

type IoniconName = React.ComponentProps<typeof Ionicons>["name"];

function tabIcon(active: IoniconName, inactive: IoniconName, fallbackColor: string) {
  return function TabIcon({
    color,
    size,
    focused,
  }: {
    color: ColorValue;
    size: number;
    focused: boolean;
  }) {
    const tint = typeof color === "string" ? color : fallbackColor;
    return <Ionicons name={focused ? active : inactive} size={size} color={tint} />;
  };
}

export default function TabsLayout() {
  const router = useRouter();
  const { colors } = useTheme();
  const [allowed, setAllowed] = useState(false);

  // Tab 是默认入口：启动时先查令牌，没有就去登录页；item 详情等子页由 401 统一兜底。
  useEffect(() => {
    let cancelled = false;
    hasSession()
      .then((hasToken) => {
        if (cancelled) return;
        if (hasToken) setAllowed(true);
        else router.replace("/login");
      })
      .catch(() => {
        if (!cancelled) router.replace("/login");
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (!allowed) {
    return (
      <View style={[styles.loading, { backgroundColor: colors.bg }]}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: {
          backgroundColor: colors.card,
          borderTopColor: colors.line,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: "500",
        },
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: FEED_VIEW_COPY.fresh.title,
          tabBarIcon: tabIcon("newspaper", "newspaper-outline", colors.accent),
        }}
      />
      <Tabs.Screen
        name="worth"
        options={{
          title: FEED_VIEW_COPY.liked.title,
          tabBarIcon: tabIcon("star", "star-outline", colors.accent),
        }}
      />
      <Tabs.Screen
        name="saved"
        options={{
          title: FEED_VIEW_COPY.saved.title,
          tabBarIcon: tabIcon("bookmark", "bookmark-outline", colors.accent),
        }}
      />
      <Tabs.Screen
        name="rejected"
        options={{
          title: FEED_VIEW_COPY.rejected.title,
          tabBarIcon: tabIcon("archive", "archive-outline", colors.accent),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
