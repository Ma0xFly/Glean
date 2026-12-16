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
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  FEEDBACK_REASON_MAX_LENGTH,
  fetchItem,
  saveFeedback,
  toggleBookmark,
  type FeedItemDetail,
  type FeedbackVerdict,
} from "../../src/api";
import { ErrorRetry } from "../../src/components/ErrorRetry";
import { ItemMeta } from "../../src/components/ItemMeta";
import { openItemUrl } from "../../src/deeplink";
import { markReadOptimistically } from "../../src/read-state";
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
  const [reasonInput, setReasonInput] = useState("");
  const [bookmarkPending, setBookmarkPending] = useState(false);
  const [feedbackPending, setFeedbackPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const actionsBusy = bookmarkPending || feedbackPending;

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
      setActionError(null);
      try {
        const detail = await fetchItem(itemId);
        if (cancelled) return;
        setItem(detail);
        setReasonInput(detail.feedback?.reason ?? "");
        setLoading(false);
        // 详情加载成功即视为看过：本地立即置已读，服务端失败不影响页面。
        markReadOptimistically(itemId);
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
    markReadOptimistically(item.id);
    void Haptics.selectionAsync().catch(() => {});
    void openItemUrl(item.url);
  };

  const handleBookmark = async () => {
    if (!item || actionsBusy) return;
    const previous = item.bookmarked;
    const next = !previous;
    setActionError(null);
    setBookmarkPending(true);
    // 先切本地图标，失败再回滚；服务端返回的最终状态覆盖乐观值。
    setItem((prev) => (prev ? { ...prev, bookmarked: next } : prev));
    try {
      const bookmarked = await toggleBookmark(item.id);
      setItem((prev) => (prev ? { ...prev, bookmarked } : prev));
      void Haptics.selectionAsync().catch(() => {});
    } catch (reason) {
      setItem((prev) => (prev ? { ...prev, bookmarked: previous } : prev));
      setActionError(reason instanceof Error ? reason.message : "收藏操作失败");
    } finally {
      setBookmarkPending(false);
    }
  };

  const handleFeedback = async (verdict: FeedbackVerdict) => {
    if (!item || actionsBusy) return;
    setActionError(null);
    setFeedbackPending(true);
    try {
      const saved = await saveFeedback(item.id, verdict, reasonInput);
      setItem((prev) => (prev ? { ...prev, feedback: saved } : prev));
      setReasonInput(saved.reason ?? "");
      void Haptics.selectionAsync().catch(() => {});
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "反馈提交失败");
    } finally {
      setFeedbackPending(false);
    }
  };

  const highlights = item?.judgment?.highlights?.trim();
  const summary = item?.summary?.trim();
  const content = item?.content?.trim();
  const transcript = item?.transcript?.trim();
  const feedback = item?.feedback ?? null;
  const upActive = feedback?.verdict === "up";
  const downActive = feedback?.verdict === "down";

  let body;
  if (loading) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  } else if (error || !item) {
    body = (
      <ErrorRetry message={error ?? "条目不存在"} onRetry={() => setReloadKey((value) => value + 1)} />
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

        <ItemMeta item={item} style={styles.meta} />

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

        <View
          style={[styles.feedbackPanel, { backgroundColor: colors.card, borderColor: colors.line }]}
        >
          <Text style={[styles.feedbackTitle, { color: colors.text }]}>你的反馈</Text>
          {feedback ? (
            <Text
              testID="feedback-status"
              style={[
                styles.feedbackStatus,
                { color: feedback.verdict === "up" ? colors.accent : colors.danger },
              ]}
              numberOfLines={2}
            >
              {`已反馈：${feedback.verdict === "up" ? "👍 有用" : "👎 没用"} · ${
                feedback.reason ? `原因：${feedback.reason}` : "未写原因"
              }`}
            </Text>
          ) : (
            <Text style={[styles.feedbackHint, { color: colors.muted }]}>
              点 👍 进入精选，点 👎 归入落选列表；原因可以不填。
            </Text>
          )}

          <TextInput
            testID="feedback-reason"
            value={reasonInput}
            onChangeText={setReasonInput}
            placeholder="写一句原因（可空）"
            placeholderTextColor={colors.muted}
            multiline
            maxLength={FEEDBACK_REASON_MAX_LENGTH}
            editable={!actionsBusy}
            style={[
              styles.reasonInput,
              { color: colors.text, backgroundColor: colors.bg, borderColor: colors.line },
            ]}
            textAlignVertical="top"
            accessibilityLabel="反馈原因"
          />

          <View style={styles.feedbackButtons}>
            <Pressable
              testID="feedback-up"
              onPress={() => void handleFeedback("up")}
              disabled={actionsBusy}
              style={({ pressed }) => [
                styles.verdictButton,
                {
                  borderColor: upActive ? colors.accent : colors.line,
                  backgroundColor: upActive ? colors.accentSoft : colors.bg,
                  opacity: actionsBusy ? 0.55 : pressed ? 0.8 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="👍 有用"
              accessibilityState={{ selected: upActive, disabled: actionsBusy }}
            >
              <Text
                style={[
                  styles.verdictText,
                  { color: upActive ? colors.accent : colors.text, fontWeight: upActive ? "700" : "500" },
                ]}
              >
                👍 有用
              </Text>
            </Pressable>
            <Pressable
              testID="feedback-down"
              onPress={() => void handleFeedback("down")}
              disabled={actionsBusy}
              style={({ pressed }) => [
                styles.verdictButton,
                {
                  borderColor: downActive ? colors.accent : colors.line,
                  backgroundColor: downActive ? colors.accentSoft : colors.bg,
                  opacity: actionsBusy ? 0.55 : pressed ? 0.8 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="👎 没用"
              accessibilityState={{ selected: downActive, disabled: actionsBusy }}
            >
              <Text
                style={[
                  styles.verdictText,
                  {
                    color: downActive ? colors.accent : colors.text,
                    fontWeight: downActive ? "700" : "500",
                  },
                ]}
              >
                👎 没用
              </Text>
            </Pressable>
          </View>
        </View>

        {highlights ? <DetailSection title="要点" text={highlights} /> : null}
        {summary ? <DetailSection title="摘要" text={summary} /> : null}
        {content ? <DetailSection title="正文" text={content} /> : null}
        {transcript ? <DetailSection title="字幕" text={transcript} /> : null}
        {!highlights && !summary && !content && !transcript ? (
          <Text style={[styles.placeholderText, { color: colors.muted }]}>暂无摘要与正文</Text>
        ) : null}
      </ScrollView>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={[styles.topBar, { paddingTop: insets.top + 4, backgroundColor: colors.bg }]}>
        <Pressable
          onPress={goBack}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="返回"
          hitSlop={4}
        >
          <Ionicons name="chevron-back" size={26} color={colors.text} />
        </Pressable>
        {item ? (
          <Pressable
            testID="bookmark-button"
            onPress={() => void handleBookmark()}
            disabled={actionsBusy}
            style={[styles.iconButton, { opacity: actionsBusy ? 0.55 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel={item.bookmarked ? "取消收藏" : "收藏"}
            accessibilityState={{ selected: item.bookmarked, disabled: actionsBusy }}
            hitSlop={4}
          >
            <Ionicons
              name={item.bookmarked ? "bookmark" : "bookmark-outline"}
              size={24}
              color={item.bookmarked ? colors.accent : colors.text}
            />
          </Pressable>
        ) : null}
      </View>

      {actionError ? (
        <View style={[styles.actionErrorBanner, { backgroundColor: colors.card, borderColor: colors.line }]}>
          <Text
            testID="action-error"
            style={[styles.actionErrorText, { color: colors.danger }]}
            accessibilityLiveRegion="polite"
          >
            {actionError}
          </Text>
        </View>
      ) : null}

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
    paddingHorizontal: 8,
    paddingBottom: 4,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  actionErrorBanner: {
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  actionErrorText: {
    fontSize: 13,
    lineHeight: 19,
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
  feedbackPanel: {
    marginTop: 16,
    borderRadius: 12,
    borderWidth: 1,
    padding: 14,
  },
  feedbackTitle: {
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 6,
  },
  feedbackStatus: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "500",
    marginBottom: 8,
  },
  feedbackHint: {
    fontSize: 12.5,
    lineHeight: 18,
    marginBottom: 8,
  },
  reasonInput: {
    minHeight: 64,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14.5,
    lineHeight: 20,
    marginBottom: 10,
  },
  feedbackButtons: {
    flexDirection: "row",
    gap: 10,
  },
  verdictButton: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1,
  },
  verdictText: {
    fontSize: 15,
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
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
