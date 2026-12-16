import { StyleSheet, Text } from "react-native";
import type { StyleProp, TextStyle } from "react-native";
import { scorePercent } from "../format";
import { useTheme } from "../theme";

export function ScoreBadge({ score, style }: { score: number | null; style?: StyleProp<TextStyle> }) {
  const { colors } = useTheme();
  const percent = scorePercent(score);
  if (percent === null) return null;
  const highlight = percent >= 75;
  return (
    <Text
      style={[
        styles.score,
        { color: highlight ? colors.accent : colors.muted, fontWeight: highlight ? "700" : "500" },
        style,
      ]}
    >
      {percent} 分
    </Text>
  );
}

const styles = StyleSheet.create({
  score: {
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
});
