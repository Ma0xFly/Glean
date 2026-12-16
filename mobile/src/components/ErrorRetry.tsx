import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme";

/** 列表首次加载失败和详情加载失败共用的错误 + 重试视图。 */
export function ErrorRetry({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={styles.center}>
      <Text style={[styles.message, { color: colors.muted }]}>{message}</Text>
      <Pressable
        onPress={onRetry}
        style={[styles.button, { borderColor: colors.accent }]}
        accessibilityRole="button"
        accessibilityLabel="重试"
      >
        <Text style={[styles.buttonText, { color: colors.accent }]}>重试</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 12,
  },
  message: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  button: {
    minWidth: 104,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 18,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: "600",
  },
});
