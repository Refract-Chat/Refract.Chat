import React, { useMemo, useState } from "react";
import { FlatList, Linking, Pressable, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { IThirdPartyNotices, IThirdPartyPackage } from "@refract-chat/sdk";

import { Icon } from "../components/Icon";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Text } from "../components/Text";
import { TextField } from "../components/TextField";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { radius } from "../theme";
import type { RootStackParamList } from "../navigation/types";
// written by `yarn notices`; rerun it when dependencies change
import notices from "../generated/thirdPartyNotices.json";

type Props = NativeStackScreenProps<RootStackParamList, "Licences">;

const { packages, texts } = notices as IThirdPartyNotices;

/** The licences of the third-party code this app ships, which each require their notice to travel with it. */
export function LicencesScreen({ navigation }: Props) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return packages;
    return packages.filter(
      (entry) => entry.name.toLowerCase().includes(needle) || entry.license.toLowerCase().includes(needle),
    );
  }, [query]);

  return (
    <Screen>
      <ScreenHeader label="About" title="Third-party licences" onBack={() => navigation.goBack()} right={null} />
      <FlatList
        data={shown}
        keyExtractor={(entry) => `${entry.name}@${entry.version}`}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={styles.hint}>
              Refract.Chat is built on open source software from many other projects. Each keeps its own licence.
            </Text>
            <TextField
              value={query}
              onChangeText={setQuery}
              placeholder={`Search ${packages.length} packages`}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel="Search third-party licences"
            />
          </View>
        }
        ListEmptyComponent={<Text style={styles.hint}>No packages match.</Text>}
        renderItem={({ item }) => {
          const key = `${item.name}@${item.version}`;
          return (
            <Notice entry={item} open={expanded === key} onToggle={() => setExpanded(expanded === key ? null : key)} />
          );
        }}
      />
    </Screen>
  );
}

function Notice({ entry, open, onToggle }: { entry: IThirdPartyPackage; open: boolean; onToggle: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const body = entry.text === null ? null : texts[entry.text];

  return (
    <View style={styles.item}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.itemRow, pressed && styles.pressed]}>
        <Icon name={open ? "chevron-down" : "chevron-right"} size={15} color={colors.faint} />
        <Text style={styles.name} numberOfLines={1}>
          {entry.name}
          {entry.version ? <Text style={styles.version}> {entry.version}</Text> : null}
        </Text>
        <Text style={styles.licence} numberOfLines={1}>
          {entry.license}
        </Text>
      </Pressable>
      {open ? (
        <View style={styles.body}>
          {entry.url ? (
            <Text style={styles.link} onPress={() => void Linking.openURL(entry.url!)}>
              {entry.url}
            </Text>
          ) : null}
          {body ? (
            <Text style={styles.text} selectable>
              {body}
            </Text>
          ) : (
            <Text style={styles.hint}>
              This package is published under {entry.license}
              {entry.author ? ` by ${entry.author}` : ""} without a licence file of its own; the licence's standard text
              applies.
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  content: {
    paddingHorizontal: 16,
    gap: 8,
  },
  header: {
    gap: 12,
    marginBottom: 4,
  },
  hint: {
    ...type.small,
    color: colors.faint,
  },
  item: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
    overflow: "hidden",
  },
  itemRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 46,
    paddingHorizontal: 14,
  },
  pressed: {
    backgroundColor: colors.surfaceHover,
  },
  name: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
  },
  version: {
    color: colors.faint,
    fontSize: 13,
  },
  licence: {
    flexShrink: 0,
    maxWidth: "40%",
    color: colors.muted,
    fontSize: 12,
  },
  body: {
    gap: 8,
    paddingHorizontal: 14,
    paddingBottom: 14,
  },
  link: {
    ...type.small,
    color: colors.accent,
  },
  text: {
    color: colors.muted,
    fontSize: 12,
    lineHeight: 17,
  },
}));
