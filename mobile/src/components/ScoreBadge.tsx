import { StyleSheet, Text } from "react-native";
import { fontSizes, useTheme } from "../theme";

/** 分数百分比由调用方算好传入；与 Web 卡片同一套语义层级：≥75 accent、50–74 中性、<50 弱化。 */
export function ScoreBadge({ percent }: { percent: number | null }) {
  const { colors } = useTheme();
  if (percent === null) return null;
  const color = percent >= 75 ? colors.accent : percent >= 50 ? colors.ink3 : colors.ink4;
  return (
    <Text
      style={[
        styles.score,
        {
          color,
          fontWeight: percent >= 75 ? "700" : "500",
          textDecorationLine: percent < 50 ? "underline" : "none",
        },
      ]}
    >
      {percent} 分
    </Text>
  );
}

const styles = StyleSheet.create({
  score: {
    fontSize: fontSizes.meta,
    fontVariant: ["tabular-nums"],
  },
});
