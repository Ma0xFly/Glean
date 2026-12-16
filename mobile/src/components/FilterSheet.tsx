import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { FeedTopic } from "../api";
import { radii, useTheme } from "../theme";

interface FilterSheetProps {
  visible: boolean;
  topics: FeedTopic[];
  topicId: number | null;
  tagId: number | null;
  onClose: () => void;
  onApply: (topicId: number | null, tagId: number | null) => void;
}

function FilterChip({
  label,
  selected,
  onPress,
  testID,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      style={[
        styles.chip,
        selected
          ? { backgroundColor: colors.accentSoft, borderColor: colors.accent }
          : { backgroundColor: colors.bg, borderColor: colors.line },
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      hitSlop={2}
    >
      <Text
        style={[
          styles.chipText,
          { color: selected ? colors.accent : colors.text, fontWeight: selected ? "600" : "400" },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function TagChipRow({
  topic,
  selectedTagId,
  onToggleTag,
  clearTag,
}: {
  topic: FeedTopic;
  selectedTagId: number | null;
  onToggleTag: (tagId: number) => void;
  clearTag?: () => void;
}) {
  return (
    <View style={styles.chipWrap}>
      {clearTag ? (
        <FilterChip
          testID="filter-tag-all"
          label="不限"
          selected={selectedTagId === null}
          onPress={clearTag}
        />
      ) : null}
      {topic.tags.map((tag) => (
        <FilterChip
          key={`tag-${topic.id}-${tag.id}`}
          testID={`filter-tag-${tag.id}`}
          label={tag.name}
          selected={selectedTagId === tag.id}
          onPress={() => onToggleTag(tag.id)}
        />
      ))}
    </View>
  );
}

/** 底部筛选弹层：主题单选，标签可单独筛；未选主题时按主题分组列出全部标签。 */
export function FilterSheet({
  visible,
  topics,
  topicId,
  tagId,
  onClose,
  onApply,
}: FilterSheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [draftTopicId, setDraftTopicId] = useState<number | null>(topicId);
  const [draftTagId, setDraftTagId] = useState<number | null>(tagId);

  useEffect(() => {
    if (!visible) return;
    // 每次打开都从当前生效的筛选开始编辑，取消关闭后不留下上次未应用的草稿。
    setDraftTopicId(topicId);
    setDraftTagId(tagId);
  }, [visible, topicId, tagId]);

  const selectAllTopics = () => {
    setDraftTopicId(null);
    setDraftTagId(null);
  };

  const selectTopic = (topic: FeedTopic) => {
    setDraftTopicId(topic.id);
    // 当前标签不属于新主题时清掉，避免主题和标签组合出永远为空的结果。
    if (draftTagId !== null && !topic.tags.some((tag) => tag.id === draftTagId)) {
      setDraftTagId(null);
    }
  };

  const toggleTag = (selectedTagId: number) => {
    setDraftTagId((current) => (current === selectedTagId ? null : selectedTagId));
  };

  const handleApply = () => {
    onApply(draftTopicId, draftTagId);
  };

  const handleClear = () => {
    setDraftTopicId(null);
    setDraftTagId(null);
    onApply(null, null);
  };

  const currentTopic =
    draftTopicId === null ? null : topics.find((topic) => topic.id === draftTopicId) ?? null;
  const topicsWithTags = topics.filter((topic) => topic.tags.length > 0);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭筛选弹层" />
        <View
          style={[
            styles.sheet,
            { backgroundColor: colors.card, paddingBottom: insets.bottom + 14 },
          ]}
        >
          <View style={styles.handleWrap}>
            <View style={[styles.handle, { backgroundColor: colors.line }]} />
          </View>

          <View style={styles.header}>
            <Text style={[styles.headerTitle, { color: colors.text }]}>筛选</Text>
            <Pressable
              onPress={onClose}
              style={styles.iconButton}
              accessibilityRole="button"
              accessibilityLabel="关闭筛选"
              hitSlop={4}
            >
              <Ionicons name="close" size={24} color={colors.text} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            <Text style={[styles.sectionTitle, { color: colors.muted }]}>主题</Text>
            <View style={styles.chipWrap}>
              <FilterChip
                testID="filter-topic-all"
                label="全部"
                selected={draftTopicId === null}
                onPress={selectAllTopics}
              />
              {topics.map((topic) => (
                <FilterChip
                  key={`topic-${topic.id}`}
                  testID={`filter-topic-${topic.id}`}
                  label={topic.name}
                  selected={draftTopicId === topic.id}
                  onPress={() => selectTopic(topic)}
                />
              ))}
            </View>

            <Text style={[styles.sectionTitle, { color: colors.muted }]}>标签</Text>
            {draftTopicId !== null ? (
              currentTopic && currentTopic.tags.length > 0 ? (
                <TagChipRow
                  topic={currentTopic}
                  selectedTagId={draftTagId}
                  onToggleTag={toggleTag}
                  clearTag={() => setDraftTagId(null)}
                />
              ) : (
                <Text style={[styles.mutedText, { color: colors.muted }]}>该主题下没有标签</Text>
              )
            ) : topicsWithTags.length > 0 ? (
              topicsWithTags.map((topic) => (
                <View key={`group-${topic.id}`}>
                  <Text style={[styles.groupTitle, { color: colors.muted }]}>{topic.name}</Text>
                  <TagChipRow
                    topic={topic}
                    selectedTagId={draftTagId}
                    onToggleTag={toggleTag}
                  />
                </View>
              ))
            ) : (
              <Text style={[styles.mutedText, { color: colors.muted }]}>暂无可选标签</Text>
            )}
          </ScrollView>

          <View style={[styles.footer, { borderTopColor: colors.line }]}>
            <Pressable
              testID="filter-clear"
              onPress={handleClear}
              style={[styles.footerButton, { borderColor: colors.line }]}
              accessibilityRole="button"
              accessibilityLabel="清除筛选"
            >
              <Text style={[styles.footerButtonText, { color: colors.text }]}>清除筛选</Text>
            </Pressable>
            <Pressable
              testID="filter-apply"
              onPress={handleApply}
              style={[styles.footerButton, { backgroundColor: colors.accent, borderColor: colors.accent }]}
              accessibilityRole="button"
              accessibilityLabel="应用筛选"
            >
              <Text style={[styles.footerButtonText, { color: colors.bg }]}>应用</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0, 0, 0, 0.45)",
  },
  sheet: {
    maxHeight: "82%",
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    paddingHorizontal: 16,
    paddingTop: 6,
  },
  handleWrap: {
    alignItems: "center",
    paddingVertical: 6,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 4,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "700",
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  scroll: {
    flexShrink: 1,
  },
  scrollContent: {
    paddingBottom: 12,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "600",
    marginTop: 12,
    marginBottom: 8,
  },
  groupTitle: {
    fontSize: 12,
    fontWeight: "600",
    marginTop: 4,
    marginBottom: 6,
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radii.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  chipText: {
    fontSize: 14,
  },
  mutedText: {
    fontSize: 13,
    lineHeight: 20,
  },
  footer: {
    flexDirection: "row",
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    marginTop: 4,
  },
  footerButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: radii.card,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  footerButtonText: {
    fontSize: 15,
    fontWeight: "600",
  },
});
