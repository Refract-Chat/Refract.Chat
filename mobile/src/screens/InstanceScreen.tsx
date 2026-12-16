import React, { useEffect, useMemo, useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { BrandMark } from "../components/Logo";
import { Screen } from "../components/Screen";
import { Text } from "../components/Text";
import { TextField } from "../components/TextField";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { instanceHost, normalizeInstanceUrl, suggestedInstanceUrl } from "../lib/instance";
import { storage } from "../lib/storage";
import type { RootStackParamList } from "../navigation/types";
import { radius, space } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "Instance" | "ChangeInstance">;

export function InstanceScreen({ navigation, route }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { instanceUrl, selectInstance } = useSession();
  const suggestion = useMemo(suggestedInstanceUrl, []);

  const [value, setValue] = useState(instanceUrl ?? suggestion);
  const [recent, setRecent] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const changing = route.name === "ChangeInstance";

  useEffect(() => {
    void storage.getRecentInstances().then(setRecent);
  }, []);

  const connect = async (raw: string) => {
    const url = normalizeInstanceUrl(raw);
    if (!url) {
      setError("Enter the address of a Refract instance, like chat.example.com.");
      return;
    }
    setValue(url);
    setBusy(true);
    setError(null);
    const failure = await selectInstance(url);
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    // on first run the navigator moves to sign-in by itself
    if (changing) navigation.goBack();
  };

  const shortcuts = [...new Set([...recent, ...(__DEV__ ? [suggestion] : [])])].filter((url) => url !== value);

  return (
    <Screen>
      <KeyboardAvoidingView behavior="padding" style={styles.flex}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.content, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 28 }]}>
          <View style={styles.top}>
            {changing ? (
              <Pressable onPress={() => navigation.goBack()} hitSlop={12} style={styles.back}>
                <Icon name="chevron-left" size={24} color={colors.muted} />
              </Pressable>
            ) : null}
            <BrandMark size={88} />
          </View>

          <View style={styles.intro}>
            <Text style={styles.label}>Step 1 · Instance</Text>
            <Text style={styles.title}>Where do you chat?</Text>
            <Text style={styles.lead}>
              Refract is self-hosted. Enter the address of the instance your account lives on.
            </Text>
          </View>

          <View style={styles.form}>
            <TextField
              label="Instance address"
              value={value}
              onChangeText={(text) => {
                setValue(text);
                setError(null);
              }}
              placeholder="chat.example.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              onSubmitEditing={() => connect(value)}
            />
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Button title="Connect" icon="arrow-right" onPress={() => connect(value)} loading={busy} />
          </View>

          {shortcuts.length > 0 ? (
            <View style={styles.shortcuts}>
              <Text style={styles.label}>Recent</Text>
              {shortcuts.map((url) => (
                <Pressable
                  key={url}
                  onPress={() => connect(url)}
                  disabled={busy}
                  style={({ pressed }) => [styles.shortcut, pressed && styles.shortcutPressed]}>
                  <View style={styles.shortcutIcon}>
                    <Icon
                      name={url === suggestion && __DEV__ ? "terminal" : "server"}
                      size={16}
                      color={colors.accent}
                    />
                  </View>
                  <View style={styles.flex}>
                    <Text style={styles.shortcutHost}>{instanceHost(url)}</Text>
                    {url === suggestion && __DEV__ ? <Text style={styles.shortcutNote}>Your dev machine</Text> : null}
                  </View>
                  <Icon name="chevron-right" size={18} color={colors.faint} />
                </Pressable>
              ))}
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const useStyles = makeStyles((colors, type) => ({
  flex: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 24,
    gap: 36,
  },
  // the crystal centred over the form, as on the web's sign-in page; back stays at the edge
  top: {
    alignItems: "center",
  },
  back: {
    position: "absolute",
    left: -6,
    top: 0,
    zIndex: 1,
  },
  intro: {
    gap: 10,
  },
  label: {
    ...type.label,
  },
  title: {
    ...type.title,
    fontSize: 32,
    letterSpacing: -1,
  },
  lead: {
    ...type.body,
    color: colors.muted,
  },
  form: {
    gap: space.lg,
  },
  error: {
    color: colors.danger,
    fontSize: 14,
  },
  shortcuts: {
    gap: 10,
  },
  shortcut: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  shortcutPressed: {
    backgroundColor: colors.surface,
  },
  shortcutIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accentBg,
  },
  shortcutHost: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "500",
  },
  shortcutNote: {
    ...type.tiny,
    marginTop: 2,
  },
}));
