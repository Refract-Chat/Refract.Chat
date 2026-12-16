import React from "react";
import { Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { orderEmojiSections, type EmojiSection } from "@refract-chat/sdk";

import { MediaImage } from "../components/MediaImage";
import { Icon } from "../components/Icon";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, Hint, SectionLabel } from "../components/SettingsRows";
import { Text } from "../components/Text";
import { usePreferences } from "../contexts/PreferencesContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useCustomEmoji } from "../hooks/useCustomEmoji";
import type { RootStackParamList } from "../navigation/types";
import { radius } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "EmojiSettings">;

// the standard set has no images of its own to preview, so a few faces stand in, as on the web
const STANDARD_PREVIEW = ["😀", "😂", "😍", "👍", "🎉", "🔥"];
const PREVIEW_COUNT = 6;

/**
 * The packs in the emoji picker: which appear there, and in what order. These
 * are the account's preferences, so the web's emoji settings show the same.
 * Turning a pack off only hides it from the picker; its emoji still show in
 * messages already sent.
 */
export function EmojiSettingsScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { preferences, updatePreferences } = usePreferences();
  const { packs } = useCustomEmoji();
  const disabled = new Set(preferences.disabledEmojiPacks ?? []);
  const sections = orderEmojiSections(packs, preferences.emojiPackOrder);

  // the whole order is saved, standard included, so a pack added later lands
  // after everything placed by hand rather than among it
  const move = (index: number, by: -1 | 1) => {
    const ids = sections.map((section) => section.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    updatePreferences({ emojiPackOrder: ids });
  };
  const setEnabled = (slug: string, enabled: boolean) => {
    const next = new Set(disabled);
    if (enabled) next.delete(slug);
    else next.add(slug);
    updatePreferences({ disabledEmojiPacks: Array.from(next) });
  };

  return (
    <Screen>
      <ScreenHeader label="Settings" title="Emoji" onBack={() => navigation.goBack()} right={null} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
        <SectionLabel>Packs</SectionLabel>
        <Card>
          {sections.map((section, index) => (
            <PackRow
              key={section.id}
              section={section}
              enabled={!section.pack || !disabled.has(section.pack.slug)}
              first={index === 0}
              last={index === sections.length - 1}
              onMove={(by) => move(index, by)}
              onEnable={(enabled) => section.pack && setEnabled(section.pack.slug, enabled)}
            />
          ))}
        </Card>
        <Hint>
          {packs.length === 0
            ? "No emoji packs have been added to this instance yet. An admin can import one from the web app."
            : "The order your emoji picker shows them in, and which appear there at all. Turning a pack off doesn't hide its emoji in messages already sent."}
        </Hint>
      </ScrollView>
    </Screen>
  );
}

interface PackRowProps {
  section: EmojiSection;
  enabled: boolean;
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1) => void;
  onEnable: (enabled: boolean) => void;
}

function PackRow({ section: { pack }, enabled, first, last, onMove, onEnable }: PackRowProps) {
  const themed = useStyles();
  const { colors } = useTheme();
  const name = pack ? pack.name : "Standard emoji";
  const preview = pack ? pack.emojis.slice(0, PREVIEW_COUNT) : [];
  const more = pack ? pack.emojis.length - preview.length : 0;

  return (
    <View style={[themed.row, !last && themed.divider]}>
      <View style={themed.text}>
        <Text style={themed.label} numberOfLines={1}>
          {name}
          {pack ? <Text style={themed.count}> {pack.emojis.length}</Text> : null}
        </Text>
        <View style={[themed.preview, !enabled && themed.off]}>
          {pack
            ? preview.map((emoji) => (
                <MediaImage key={emoji.id} media={emoji.media} size={20} label={`:${emoji.name}:`} />
              ))
            : STANDARD_PREVIEW.map((emoji) => (
                <Text key={emoji} style={themed.previewEmoji}>
                  {emoji}
                </Text>
              ))}
          {more > 0 ? <Text style={themed.count}>+{more}</Text> : null}
        </View>
      </View>
      {(["up", "down"] as const).map((direction) => {
        const edge = direction === "up" ? first : last;
        return (
          <Pressable
            key={direction}
            disabled={edge}
            onPress={() => onMove(direction === "up" ? -1 : 1)}
            accessibilityRole="button"
            accessibilityLabel={`Move ${name} ${direction}`}
            accessibilityState={{ disabled: edge }}
            style={({ pressed }) => [themed.move, edge && themed.moveDisabled, pressed && themed.pressed]}>
            <Icon name={direction === "up" ? "arrow-up" : "arrow-down"} size={16} color={colors.muted} />
          </Pressable>
        );
      })}
      {pack ? (
        <Switch
          value={enabled}
          onValueChange={onEnable}
          accessibilityLabel={`Show ${name} in the emoji picker`}
          trackColor={{ false: colors.surface, true: colors.accent }}
          thumbColor={enabled ? colors.onAccent : colors.muted}
          ios_backgroundColor={colors.surface}
        />
      ) : (
        <Text style={themed.always}>Always on</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 16,
    gap: 12,
  },
});

const useStyles = makeStyles((colors, type) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 64,
    paddingLeft: 16,
    paddingRight: 12,
    paddingVertical: 10,
  },
  divider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  text: { flex: 1, gap: 6 },
  label: { color: colors.text, fontSize: 15 },
  count: { ...type.small, color: colors.faint },
  preview: { flexDirection: "row", alignItems: "center", gap: 4 },
  previewEmoji: { width: 20, fontSize: 16, lineHeight: 20, textAlign: "center" },
  off: { opacity: 0.4 },
  move: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    backgroundColor: colors.input,
  },
  moveDisabled: { opacity: 0.4 },
  pressed: { backgroundColor: colors.surfaceHover },
  always: { ...type.small, color: colors.faint, minWidth: 51, textAlign: "center" },
}));
