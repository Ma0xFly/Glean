import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text } from "react-native";
import type { FeedListItem } from "../api";
import { openItemSource } from "../deeplink";
import { rejectionReasonLabel } from "../format";
import { markReadOptimistically, useIsRead } from "../read-state";
import { fontSizes, radii, useTheme } from "../theme";
import { ItemMeta } from "./ItemMeta";

function tapFeedback(): void {
  void Haptics.selectionAsync().catch(() => {});
}

export function FeedCard({ item }: { item: FeedListItem }) {
  const router = useRouter();
  const { colors } = useTheme();
  const read = useIsRead(item);
  const rejection =
    "rejectionReason" in item
      ? item.rejectionDetail ?? rejectionReasonLabel(item.rejectionReason)
      : null;

  const openDetail = () => {
    tapFeedback();
    router.push({ pathname: "/item/[id]", params: { id: String(item.id) } });
  };

  // 标题外链不经详情页：先本地置已读让底色立刻变化，再异步落库，失败不回滚。
  const openSource = () => {
    markReadOptimistically(item.id);
    tapFeedback();
    void openItemSource(item);
  };

  return (
    <Pressable
      onPress={openDetail}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: pressed && read ? colors.readBgHover : read ? colors.readBg : colors.card,
          borderColor: pressed ? colors.lineStrong : colors.line,
          opacity: pressed ? 0.9 : 1,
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

      <ItemMeta item={item} />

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
    borderRadius: radii.card,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginBottom: 10,
  },
  titleWrap: {
    minHeight: 44,
    justifyContent: "center",
  },
  title: {
    fontSize: fontSizes.title,
    fontWeight: "600",
    lineHeight: 26,
  },
  recommendation: {
    marginTop: 4,
    fontSize: fontSizes.body,
    lineHeight: 24,
  },
  rejection: {
    marginTop: 6,
    fontSize: fontSizes.meta,
    lineHeight: 18,
  },
});
