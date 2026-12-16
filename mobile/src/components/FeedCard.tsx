import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text } from "react-native";
import { markRead, type FeedItem } from "../api";
import { openItemUrl } from "../deeplink";
import { rejectionReasonLabel } from "../format";
import { markReadLocal, useIsRead } from "../read-state";
import { useTheme } from "../theme";
import { ItemMeta } from "./ItemMeta";

function tapFeedback(): void {
  void Haptics.selectionAsync().catch(() => {});
}

export function FeedCard({ item }: { item: FeedItem }) {
  const router = useRouter();
  const { colors } = useTheme();
  const read = useIsRead(item);
  const rejection = item.rejectionDetail ?? rejectionReasonLabel(item.rejectionReason);

  const openDetail = () => {
    tapFeedback();
    router.push({ pathname: "/item/[id]", params: { id: String(item.id) } });
  };

  // 标题外链不经详情页：先本地置已读让底色立刻变化，再异步落库，失败不回滚。
  const openSource = () => {
    markReadLocal(item.id);
    void markRead(item.id).catch(() => {});
    tapFeedback();
    void openItemUrl(item.url);
  };

  return (
    <Pressable
      onPress={openDetail}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: read ? colors.readBg : colors.card,
          borderColor: colors.line,
          opacity: pressed ? 0.88 : 1,
        },
      ]}
      accessibilityRole="button"
      accessibilityLabel={`查看详情：${item.title}`}
    >
      <Pressable
        onPress={openSource}
        style={styles.titleWrap}
        accessibilityRole="link"
        accessibilityLabel={`打开原文：${item.title}`}
      >
        <Text style={[styles.title, { color: read ? colors.readText : colors.text }]} numberOfLines={2}>
          {item.title}
        </Text>
      </Pressable>

      <ItemMeta
        source={item.source}
        author={item.author}
        publishedAt={item.publishedAt}
        score={item.score}
      />

      {item.recommendation ? (
        <Text style={[styles.recommendation, { color: colors.muted }]} numberOfLines={2}>
          {item.recommendation}
        </Text>
      ) : null}

      {rejection ? (
        <Text style={[styles.rejection, { color: colors.muted }]} numberOfLines={1}>
          落选原因：{rejection}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 15,
    paddingVertical: 14,
    marginBottom: 10,
  },
  titleWrap: {
    minHeight: 44,
    justifyContent: "center",
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
    lineHeight: 24,
  },
  recommendation: {
    marginTop: 4,
    fontSize: 13.5,
    lineHeight: 20,
  },
  rejection: {
    marginTop: 6,
    fontSize: 12.5,
    lineHeight: 18,
  },
});
