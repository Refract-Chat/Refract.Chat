import React, { useMemo, useState } from "react";
import { FlatList, Keyboard, Pressable, TextInput, View, useWindowDimensions } from "react-native";

import {
  enabledEmojiPacks,
  isEmojiSectionOpen,
  orderEmojiSections,
  searchEmoji,
  standardEmojiFromData,
  type EmojiSearchResult,
  type StandardEmoji,
  type StandardEmojiData,
} from "@refract-chat/sdk";

import { usePreferences } from "../contexts/PreferencesContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useCustomEmoji } from "../hooks/useCustomEmoji";
import { emojiPickerRows, type PickerRow } from "../lib/emojiPickerRows";
import { fonts, radius } from "../theme";
import { MediaImage } from "./MediaImage";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";
import { Text } from "./Text";

export type PickedEmoji = { emoji: string } | { customEmojiId: number; name: string };

const COLUMNS = 8;
const HEADER_HEIGHT = 40;

// the web picker's dataset, so both offer and find the same emoji. read on first open
let standardEmoji: StandardEmoji[] | null = null;
const loadStandardEmoji = () =>
  (standardEmoji ??= standardEmojiFromData(require("emoji-picker-react/dist/data/emojis.json") as StandardEmojiData));

interface EmojiPickerSheetProps {
  visible: boolean;
  onClose: () => void;
  onPick: (emoji: PickedEmoji) => void;
  title?: string;
  /** only emoji every device has, for places custom ones can't go (a status) */
  standardOnly?: boolean;
}

/**
 * The standard set and the instance's packs, as the web picker shows them: in
 * the user's order, without the packs they switched off, each opening and
 * closing as it does there. Only the rows on screen are drawn, and the picker
 * is mounted only while open, so closing releases its images.
 */
export function EmojiPickerSheet({ visible, onClose, onPick, title = "React", standardOnly }: EmojiPickerSheetProps) {
  const { height } = useWindowDimensions();
  return (
    <Sheet visible={visible} onClose={onClose} title={title} style={{ height: Math.min(height * 0.7, 560) }}>
      {visible ? (
        <EmojiPicker
          standardOnly={standardOnly}
          onPick={(emoji) => {
            onPick(emoji);
            onClose();
          }}
        />
      ) : null}
    </Sheet>
  );
}

function EmojiPicker({ standardOnly, onPick }: Pick<EmojiPickerSheetProps, "standardOnly" | "onPick">) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { preferences, updatePreferences } = usePreferences();
  // opening the picker refreshes the catalogue, so emoji deleted since are gone
  const { packs } = useCustomEmoji(true);
  const [query, setQuery] = useState("");
  const [width, setWidth] = useState(0);
  const standard = loadStandardEmoji();
  const expanded = preferences.emojiPackExpanded;
  const searching = query.trim().length > 0;
  const cell = width / COLUMNS;

  const sections = useMemo(
    () =>
      orderEmojiSections(
        standardOnly ? [] : enabledEmojiPacks(packs, preferences.disabledEmojiPacks),
        preferences.emojiPackOrder,
      ),
    [standardOnly, packs, preferences.disabledEmojiPacks, preferences.emojiPackOrder],
  );
  const results = useMemo(
    () => (searching ? searchEmoji(sections, standard, query) : null),
    [searching, sections, standard, query],
  );
  const { rows, offsets, headers } = useMemo(
    () =>
      emojiPickerRows({
        sections,
        standard,
        results,
        isOpen: (id) => isEmojiSectionOpen(id, expanded),
        columns: COLUMNS,
        headerHeight: HEADER_HEIGHT,
        rowHeight: cell,
      }),
    [sections, standard, results, expanded, cell],
  );

  // saved whole, so a section never touched keeps following the default
  const toggle = (id: string) =>
    updatePreferences({ emojiPackExpanded: { ...expanded, [id]: !isEmojiSectionOpen(id, expanded) } });

  const pick = (result: EmojiSearchResult) =>
    onPick(
      result.kind === "custom"
        ? { customEmojiId: result.emoji.id, name: result.emoji.name }
        : { emoji: result.emoji.char },
    );

  const renderRow = ({ item }: { item: PickerRow }) =>
    item.kind === "header" ? (
      <Pressable
        onPress={() => toggle(item.id)}
        accessibilityRole="button"
        accessibilityState={{ expanded: item.open }}
        style={({ pressed }) => [styles.header, pressed && styles.pressed]}>
        <Icon name={item.open ? "chevron-down" : "chevron-right"} size={14} color={colors.faint} />
        <Text style={styles.headerLabel} numberOfLines={1}>
          {item.label}
        </Text>
        {item.count !== null ? <Text style={styles.headerCount}>{item.count}</Text> : null}
      </Pressable>
    ) : (
      <View style={styles.row}>
        {item.cells.map((result) => (
          <Pressable
            key={result.kind === "custom" ? result.emoji.id : result.emoji.char}
            onPress={() => pick(result)}
            accessibilityRole="button"
            accessibilityLabel={result.kind === "custom" ? `:${result.emoji.name}:` : result.emoji.name}
            style={({ pressed }) => [styles.cell, { width: cell, height: cell }, pressed && styles.cellPressed]}>
            {result.kind === "custom" ? (
              <MediaImage media={result.emoji.media} size={Math.min(30, cell * 0.7)} />
            ) : (
              <Text style={styles.emoji}>{result.emoji.char}</Text>
            )}
          </Pressable>
        ))}
      </View>
    );

  return (
    <View style={styles.content}>
      <View style={styles.search}>
        <Icon name="search" size={16} color={colors.faint} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search emoji"
          accessibilityLabel="Search emoji"
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          keyboardAppearance={colors.light ? "light" : "dark"}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          onSubmitEditing={Keyboard.dismiss}
          style={styles.input}
        />
        {query ? (
          <Pressable
            onPress={() => setQuery("")}
            accessibilityRole="button"
            accessibilityLabel="Clear emoji search"
            style={styles.clear}>
            <Icon name="x" size={18} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.list} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {width > 0 ? (
          <FlatList
            data={rows}
            renderItem={renderRow}
            keyExtractor={(row) => row.key}
            getItemLayout={(_, index) => ({
              index,
              offset: offsets[index],
              length: rows[index].kind === "header" ? HEADER_HEIGHT : cell,
            })}
            stickyHeaderIndices={searching ? undefined : headers}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            initialNumToRender={14}
            maxToRenderPerBatch={10}
            windowSize={5}
            ListEmptyComponent={
              <Text style={styles.empty}>{searching ? "No emoji match that search." : "No emoji to show."}</Text>
            }
          />
        ) : null}
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  content: { flex: 1, minHeight: 0, gap: 10 },
  search: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    paddingLeft: 12,
    gap: 8,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
  },
  input: { flex: 1, minHeight: 46, color: colors.text, fontFamily: fonts.regular, fontSize: 16 },
  clear: { width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  list: { flex: 1, minHeight: 0 },
  header: {
    height: HEADER_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 6,
    // drawn over the emoji scrolling under it
    backgroundColor: colors.overlay,
  },
  headerLabel: { ...type.label, flex: 1 },
  headerCount: { color: colors.faint, fontSize: 11 },
  pressed: { opacity: 0.65 },
  row: { flexDirection: "row" },
  cell: { alignItems: "center", justifyContent: "center", borderRadius: radius.md },
  cellPressed: { backgroundColor: colors.accentBg },
  emoji: { fontSize: 26 },
  empty: { color: colors.muted, fontSize: 14, textAlign: "center", padding: 16 },
}));
