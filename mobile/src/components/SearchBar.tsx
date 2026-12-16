import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SEARCH_QUERY_MAX_LENGTH } from "../api";
import { useTheme } from "../theme";

interface SearchBarProps {
  value: string;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
  onClear: () => void;
}

/** 搜索输入行：回车或点「搜索」才提交，避免每个字都打一次请求。 */
export function SearchBar({ value, onChangeText, onSubmit, onClear }: SearchBarProps) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.row, { backgroundColor: colors.card, borderColor: colors.line }]}
    >
      <Ionicons name="search-outline" size={18} color={colors.muted} />
      <TextInput
        testID="search-input"
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit}
        placeholder="搜索标题或摘要"
        placeholderTextColor={colors.muted}
        returnKeyType="search"
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={SEARCH_QUERY_MAX_LENGTH}
        style={[styles.input, { color: colors.text }]}
        accessibilityLabel="搜索词"
      />
      {value.length > 0 ? (
        <Pressable
          testID="search-clear"
          onPress={onClear}
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel="清空搜索"
          hitSlop={2}
        >
          <Ionicons name="close-circle" size={19} color={colors.muted} />
        </Pressable>
      ) : null}
      <Pressable
        testID="search-submit"
        onPress={onSubmit}
        style={styles.submitButton}
        accessibilityRole="button"
        accessibilityLabel="提交搜索"
        hitSlop={2}
      >
        <Text style={[styles.submitText, { color: colors.accent }]}>搜索</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 48,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingLeft: 12,
    borderWidth: 1,
    borderRadius: 12,
  },
  input: {
    flex: 1,
    minHeight: 44,
    fontSize: 15,
    paddingVertical: 8,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  submitButton: {
    minWidth: 52,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  submitText: {
    fontSize: 14,
    fontWeight: "600",
  },
});
