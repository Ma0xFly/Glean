import { Ionicons } from "@expo/vector-icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  RefreshControl,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  fetchFeed,
  type FeedItem,
  type FeedTopic,
  type FeedView,
  SEARCH_QUERY_MAX_LENGTH,
} from "../api";
import { FEED_VIEW_COPY } from "../feed-views";
import { groupByBeijingDay } from "../format";
import { useTheme } from "../theme";
import { ErrorRetry } from "./ErrorRetry";
import { FeedCard } from "./FeedCard";
import { FilterSheet } from "./FilterSheet";
import { SearchBar } from "./SearchBar";

function ActiveChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onRemove}
      style={[styles.chip, { backgroundColor: colors.card, borderColor: colors.line }]}
      accessibilityRole="button"
      accessibilityLabel={`移除${label}`}
      hitSlop={2}
    >
      <Text style={[styles.chipText, { color: colors.text }]} numberOfLines={1}>
        {label}
      </Text>
      <Ionicons name="close" size={15} color={colors.muted} />
    </Pressable>
  );
}

/** 四个 Tab 共用：只有 view 不同，其余加载、搜索筛选、分组、错误与空态行为一致。 */
export function FeedScreen({ view }: { view: FeedView }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { title, emptyText } = FEED_VIEW_COPY[view];

  const [items, setItems] = useState<FeedItem[]>([]);
  const [topics, setTopics] = useState<FeedTopic[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [topicId, setTopicId] = useState<number | null>(null);
  const [tagId, setTagId] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [qDraft, setQDraft] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);

  const requestSeq = useRef(0);

  const load = useCallback(
    async (mode: "initial" | "refresh") => {
      const seq = ++requestSeq.current;
      if (mode === "initial") setLoading(true);
      else setRefreshing(true);
      setError(null);

      try {
        const response = await fetchFeed(view, { topicId, tagId, q: q || undefined });
        if (seq !== requestSeq.current) return;
        setItems(response.items);
        setTopics(response.topics);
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
    [view, topicId, tagId, q],
  );

  useEffect(() => {
    // 搜索/筛选变化后先清空旧结果，避免把上一个条件的列表当成新条件的加载结果。
    setItems([]);
    void load("initial");
    return () => {
      requestSeq.current += 1;
    };
  }, [load]);

  const sections = useMemo(() => groupByBeijingDay(items), [items]);
  const selectedTopic = topicId === null ? null : topics.find((topic) => topic.id === topicId) ?? null;
  const selectedTag =
    tagId === null
      ? null
      : topics.flatMap((topic) => topic.tags).find((tag) => tag.id === tagId) ?? null;
  const hasActiveFilters = topicId !== null || tagId !== null;
  const hasActiveCriteria = hasActiveFilters || q !== "";

  const applySearch = () => {
    const next = qDraft.trim().slice(0, SEARCH_QUERY_MAX_LENGTH);
    setQDraft(next);
    setQ(next);
    Keyboard.dismiss();
  };

  const clearSearch = () => {
    setQDraft("");
    setQ("");
  };

  const toggleSearch = () => {
    if (searchOpen) {
      setSearchOpen(false);
      setQDraft(q);
    } else {
      setQDraft(q);
      setSearchOpen(true);
    }
  };

  const applyFilters = (nextTopicId: number | null, nextTagId: number | null) => {
    setTopicId(nextTopicId);
    setTagId(nextTagId);
    setFilterOpen(false);
  };

  const clearAllCriteria = () => {
    setTopicId(null);
    setTagId(null);
    setQ("");
    setQDraft("");
    setSearchOpen(false);
  };

  const topBar = (
    <View style={[styles.topBar, { paddingTop: insets.top + 10, backgroundColor: colors.bg }]}>
      <Text style={[styles.heading, { color: colors.text }]} numberOfLines={1}>
        {title}
      </Text>
      <View style={styles.topActions}>
        <Pressable
          testID="search-toggle"
          onPress={toggleSearch}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={searchOpen ? "收起搜索" : "搜索"}
          hitSlop={4}
        >
          <Ionicons name={searchOpen ? "close" : "search-outline"} size={24} color={colors.text} />
        </Pressable>
        <Pressable
          testID="filter-toggle"
          onPress={() => setFilterOpen(true)}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="筛选"
          hitSlop={4}
        >
          <Ionicons name="options-outline" size={24} color={colors.text} />
          {hasActiveFilters ? <View style={[styles.filterDot, { backgroundColor: colors.accent }]} /> : null}
        </Pressable>
        <Pressable
          testID="refresh-button"
          onPress={() => void load("refresh")}
          disabled={loading || refreshing}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={`刷新${title}`}
          hitSlop={4}
        >
          {loading || refreshing ? (
            <ActivityIndicator color={colors.accent} />
          ) : (
            <Ionicons name="refresh-outline" size={24} color={colors.text} />
          )}
        </Pressable>
      </View>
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
    body = <ErrorRetry message={error} onRetry={() => void load("initial")} />;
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
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              {hasActiveCriteria ? "没有匹配的条目" : emptyText}
            </Text>
            {hasActiveCriteria ? (
              <Pressable
                testID="clear-criteria"
                onPress={clearAllCriteria}
                style={[styles.clearButton, { borderColor: colors.accent }]}
                accessibilityRole="button"
                accessibilityLabel="清除筛选"
              >
                <Text style={[styles.clearButtonText, { color: colors.accent }]}>清除筛选</Text>
              </Pressable>
            ) : null}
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

      {searchOpen ? (
        <SearchBar
          value={qDraft}
          onChangeText={setQDraft}
          onSubmit={applySearch}
          onClear={clearSearch}
        />
      ) : null}

      {hasActiveCriteria ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipRow}
          contentContainerStyle={styles.chipRowContent}
        >
          {q ? <ActiveChip label={`搜索：${q}`} onRemove={clearSearch} /> : null}
          {topicId !== null ? (
            <ActiveChip
              label={`主题：${selectedTopic?.name ?? `#${topicId}`}`}
              onRemove={() => setTopicId(null)}
            />
          ) : null}
          {tagId !== null ? (
            <ActiveChip
              label={`标签：${selectedTag?.name ?? `#${tagId}`}`}
              onRemove={() => setTagId(null)}
            />
          ) : null}
        </ScrollView>
      ) : null}

      {body}

      <FilterSheet
        visible={filterOpen}
        topics={topics}
        topicId={topicId}
        tagId={tagId}
        onClose={() => setFilterOpen(false)}
        onApply={applyFilters}
      />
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
    flexShrink: 1,
    marginRight: 6,
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  filterDot: {
    position: "absolute",
    top: 10,
    right: 10,
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  chipRow: {
    flexGrow: 0,
  },
  chipRowContent: {
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 22,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 12.5,
    maxWidth: 220,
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
    gap: 12,
    paddingVertical: 80,
  },
  emptyText: {
    fontSize: 14,
  },
  clearButton: {
    minWidth: 120,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1,
  },
  clearButtonText: {
    fontSize: 14,
    fontWeight: "600",
  },
  errorText: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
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
