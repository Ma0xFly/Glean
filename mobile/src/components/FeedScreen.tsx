import { Ionicons } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { fetchFeed, type FeedItem, type FeedView } from "../api";
import { groupByBeijingDay } from "../format";
import { useTheme } from "../theme";
import { FeedCard } from "./FeedCard";

const EMPTY_TEXT: Record<FeedView, string> = {
  fresh: "还没有情报",
  liked: "还没有精选条目",
  saved: "还没有收藏的条目",
  rejected: "还没有落选条目",
};

/** 四个 Tab 共用：只有 view 不同，其余加载、分组、错误与空态行为一致。 */
export function FeedScreen({ view, title }: { view: FeedView; title: string }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<FeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const load = useCallback(
    async (mode: "initial" | "refresh") => {
      const seq = ++requestSeq.current;
      if (mode === "initial") setLoading(true);
      else setRefreshing(true);
      setError(null);

      try {
        const response = await fetchFeed(view);
        if (seq !== requestSeq.current) return;
        setItems(response.items);
      } catch (reason) {
        if (seq !== requestSeq.current) return;
        setError(reason instanceof Error ? reason.message : "加载失败");
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [view],
  );

  useEffect(() => {
    void load("initial");
    return () => {
      // 离开页面或切 Tab 时让旧请求的结果失效，避免覆盖新 view 的数据。
      requestSeq.current += 1;
    };
  }, [load]);

  const sections = useMemo(() => groupByBeijingDay(items), [items]);

  const topBar = (
    <View style={[styles.topBar, { paddingTop: insets.top + 10, backgroundColor: colors.bg }]}>
      <Text style={[styles.heading, { color: colors.text }]}>{title}</Text>
      <Pressable
        onPress={() => void load("refresh")}
        disabled={loading || refreshing}
        style={styles.refreshButton}
        accessibilityRole="button"
        accessibilityLabel={`刷新${title}`}
        hitSlop={4}
      >
        {refreshing ? (
          <ActivityIndicator color={colors.accent} />
        ) : (
          <Ionicons name="refresh-outline" size={24} color={colors.text} />
        )}
      </Pressable>
    </View>
  );

  let body;
  if (loading && items.length === 0) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
        <Text style={[styles.hint, { color: colors.muted }]}>加载中…</Text>
      </View>
    );
  } else if (error && items.length === 0) {
    body = (
      <View style={styles.center}>
        <Text style={[styles.errorText, { color: colors.muted }]}>{error}</Text>
        <Pressable
          onPress={() => void load("initial")}
          style={[styles.retryButton, { borderColor: colors.accent }]}
          accessibilityRole="button"
          accessibilityLabel="重试"
        >
          <Text style={[styles.retryText, { color: colors.accent }]}>重试</Text>
        </Pressable>
      </View>
    );
  } else {
    body = (
      <SectionList
        sections={sections}
        keyExtractor={(item) => String(item.id)}
        renderItem={({ item }) => <FeedCard item={item} />}
        renderSectionHeader={({ section }) => (
          <Text style={[styles.sectionTitle, { color: colors.muted }]}>{section.title}</Text>
        )}
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          error ? (
            <View style={styles.errorBanner}>
              <Text style={[styles.errorText, { color: colors.muted }]}>{error}</Text>
              <Pressable
                onPress={() => void load("refresh")}
                style={styles.errorRetry}
                accessibilityRole="button"
                accessibilityLabel="重试"
              >
                <Text style={[styles.retryText, { color: colors.accent }]}>重试</Text>
              </Pressable>
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: colors.muted }]}>{EMPTY_TEXT[view]}</Text>
          </View>
        }
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load("refresh")}
            tintColor={colors.accent}
            colors={[colors.accent]}
            progressBackgroundColor={colors.card}
          />
        }
      />
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      {topBar}
      {body}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  heading: {
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
  refreshButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  listContent: {
    flexGrow: 1,
    paddingHorizontal: 14,
    paddingBottom: 24,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "600",
    paddingTop: 10,
    paddingBottom: 6,
    paddingHorizontal: 2,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 12,
  },
  hint: {
    fontSize: 13,
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 80,
  },
  emptyText: {
    fontSize: 14,
  },
  errorText: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  retryButton: {
    minWidth: 104,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 18,
  },
  retryText: {
    fontSize: 15,
    fontWeight: "600",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 8,
  },
  errorRetry: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
});
