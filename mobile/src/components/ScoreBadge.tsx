import { StyleSheet, Text } from "react-native";
import { useTheme } from "../theme";

/** 分数百分比由调用方算好传入，避免调用方和徽章各算一次「有没有分数」。 */
export function ScoreBadge({ percent }: { percent: number | null }) {
  const { colors } = useTheme();
  if (percent === null) return null;
  const highlight = percent >= 75;
  return (
    <Text
      style={[
        styles.score,
        { color: highlight ? colors.accent : colors.muted, fontWeight: highlight ? "700" : "500" },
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
