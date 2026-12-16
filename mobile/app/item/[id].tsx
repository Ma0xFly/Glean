import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { fetchItem, markRead, type FeedItemDetail } from "../../src/api";
import { ItemMeta } from "../../src/components/ItemMeta";
import { openItemUrl } from "../../src/deeplink";
import { markReadLocal } from "../../src/read-state";
import { useTheme } from "../../src/theme";

function DetailSection({ title, text }: { title: string; text: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.muted }]}>{title}</Text>
      <Text style={[styles.body, { color: colors.text }]} selectable>
        {text}
      </Text>
    </View>
  );
}

export default function ItemDetailScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const rawId = Array.isArray(params.id) ? params.id[0] : params.id;
  const itemId = Number(rawId);

  const [item, setItem] = useState<FeedItemDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      if (!Number.isInteger(itemId) || itemId <= 0) {
        setLoading(false);
        setError("条目不存在");
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const detail = await fetchItem(itemId);
        if (cancelled) return;
        setItem(detail);
        setLoading(false);
        // 详情加载成功即视为看过：本地立即置已读，服务端失败不影响页面。
        markReadLocal(itemId);
        void markRead(itemId).catch(() => {});
      } catch (reason) {
        if (cancelled) return;
        setError(reason instanceof Error ? reason.message : "加载失败");
        setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [itemId, reloadKey]);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const openSource = () => {
    if (!item) return;
    markReadLocal(item.id);
    void markRead(item.id).catch(() => {});
    void Haptics.selectionAsync().catch(() => {});
    void openItemUrl(item.url);
  };

  const highlights = item?.judgment?.highlights?.trim();
  const summary = item?.summary?.trim();
  const content = item?.content?.trim();
  const transcript = item?.transcript?.trim();

  let body;
  if (loading) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  } else if (error || !item) {
    body = (
      <View style={styles.center}>
        <Text style={[styles.errorText, { color: colors.muted }]}>{error ?? "条目不存在"}</Text>
        <Pressable
          onPress={() => setReloadKey((value) => value + 1)}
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
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
      >
        <Pressable
          onPress={openSource}
          style={styles.titleWrap}
          accessibilityRole="link"
          accessibilityLabel={`打开原文：${item.title}`}
        >
          <Text style={[styles.title, { color: colors.text }]}>{item.title}</Text>
        </Pressable>

        <ItemMeta
          source={item.source}
          author={item.author}
          publishedAt={item.publishedAt}
          score={item.score}
          style={styles.meta}
        />

        {item.recommendation ? (
          <View
            style={[
              styles.recommendationBox,
              { backgroundColor: colors.accentSoft, borderLeftColor: colors.accent },
            ]}
          >
            <Text style={[styles.recommendationLabel, { color: colors.accent }]}>推荐理由</Text>
            <Text style={[styles.recommendationText, { color: colors.text }]}>
              {item.recommendation}
            </Text>
          </View>
        ) : null}

        {highlights ? <DetailSection title="要点" text={highlights} /> : null}
        {summary ? <DetailSection title="摘要" text={summary} /> : null}
        {content ? <DetailSection title="正文" text={content} /> : null}
        {transcript ? <DetailSection title="字幕" text={transcript} /> : null}
        {!highlights && !summary && !content && !transcript ? (
          <Text style={[styles.placeholderText, { color: colors.muted }]}>暂无摘要与正文</Text>
        ) : null}

        <View style={[styles.footer, { borderTopColor: colors.line }]}>
          <Text style={[styles.placeholderText, { color: colors.muted }]}>
            反馈与收藏将在下一阶段提供
          </Text>
        </View>
      </ScrollView>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={[styles.topBar, { paddingTop: insets.top + 4, backgroundColor: colors.bg }]}>
        <Pressable
          onPress={goBack}
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel="返回"
          hitSlop={4}
        >
          <Ionicons name="chevron-back" size={26} color={colors.text} />
        </Pressable>
      </View>
      {body}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  topBar: {
    paddingHorizontal: 8,
    paddingBottom: 4,
  },
  backButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  content: {
    paddingHorizontal: 16,
  },
  titleWrap: {
    minHeight: 44,
    justifyContent: "center",
    paddingBottom: 4,
  },
  title: {
    fontSize: 22,
    fontWeight: "700",
    lineHeight: 31,
  },
  meta: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  recommendationBox: {
    marginTop: 14,
    borderLeftWidth: 3,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  recommendationLabel: {
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 4,
  },
  recommendationText: {
    fontSize: 15,
    lineHeight: 23,
  },
  section: {
    marginTop: 20,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "600",
    marginBottom: 6,
  },
  body: {
    fontSize: 15,
    lineHeight: 24,
  },
  placeholderText: {
    fontSize: 13,
    textAlign: "center",
    marginTop: 20,
  },
  footer: {
    marginTop: 28,
    paddingTop: 18,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 12,
  },
  errorText: {
    fontSize: 14,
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
});
