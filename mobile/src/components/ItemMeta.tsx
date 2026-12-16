import { StyleSheet, Text, View } from "react-native";
import type { StyleProp, TextStyle } from "react-native";
import { formatTime, scorePercent, sourceLabel } from "../format";
import { useTheme } from "../theme";
import { ScoreBadge } from "./ScoreBadge";

interface ItemMetaProps {
  source: string;
  author: string | null;
  publishedAt: string | null;
  score: number | null;
  style?: StyleProp<TextStyle>;
}

/** 来源 · 作者（有才显示）· 时间 · 分数；分数单独着色，整行在窄屏上截断前面的文字。 */
export function ItemMeta({ source, author, publishedAt, score, style }: ItemMetaProps) {
  const { colors } = useTheme();
  const pieces = [sourceLabel(source)];
  if (author) pieces.push(author);
  pieces.push(formatTime(publishedAt) ?? "时间未知");
  const hasScore = scorePercent(score) !== null;

  return (
    <View style={styles.row}>
      <Text style={[styles.meta, { color: colors.muted }, style]} numberOfLines={1}>
        {pieces.join(" · ")}
        {hasScore ? " · " : ""}
      </Text>
      <ScoreBadge score={score} />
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
    fontSize: 12,
    lineHeight: 18,
  },
});
