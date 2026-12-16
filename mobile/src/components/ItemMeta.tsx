import { StyleSheet, Text, View } from "react-native";
import type { StyleProp, TextStyle } from "react-native";
import type { FeedItem } from "../api";
import { formatTime, scorePercent, sourceLabel } from "../format";
import { fontSizes, useTheme } from "../theme";
import { ScoreBadge } from "./ScoreBadge";

interface ItemMetaProps {
  item: Pick<FeedItem, "source" | "author" | "publishedAt" | "score">;
  style?: StyleProp<TextStyle>;
}

/** 来源 · 作者（有才显示）· 时间 · 分数；分数单独着色，整行在窄屏上截断前面的文字。 */
export function ItemMeta({ item, style }: ItemMetaProps) {
  const { colors } = useTheme();
  const pieces = [sourceLabel(item.source)];
  if (item.author) pieces.push(item.author);
  pieces.push(formatTime(item.publishedAt) ?? "时间未知");
  const percent = scorePercent(item.score);

  return (
    <View style={styles.row}>
      <Text style={[styles.meta, { color: colors.muted }, style]} numberOfLines={1}>
        {pieces.join(" · ")}
        {percent !== null ? " · " : ""}
      </Text>
      <ScoreBadge percent={percent} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 2,
  },
  meta: {
    flexShrink: 1,
    fontSize: fontSizes.meta,
    lineHeight: 18,
  },
});
