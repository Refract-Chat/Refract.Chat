import React, { useRef, useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, TextInput, View, type TextInputInstance } from "react-native";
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
import { instanceHost } from "../lib/instance";
import type { RootStackParamList } from "../navigation/types";
import { alpha, radius, space } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "Login">;

export function LoginScreen({ navigation }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { instanceUrl, instance, login } = useSession();
  const passwordRef = useRef<TextInputInstance>(null);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const host = instanceUrl ? instanceHost(instanceUrl) : "";
  // until the instance's details load, assume email works
  // @TODO we shouldn't assume email works, to shift this and make it use the list of methods the server returns
  const emailEnabled = instance?.authMethods.find((method) => method.name === "email")?.enabled ?? true;

  const submit = async () => {
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await login(email, password);
    setBusy(false);
    if (result.error) setError(result.error);
    if (result.notice) setNotice(result.notice);
  };

  return (
    <Screen>
      <KeyboardAvoidingView behavior="padding" style={styles.flex}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.content, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 28 }]}>
          <View style={styles.brand}>
            <BrandMark size={88} />
          </View>

          <View style={styles.intro}>
            <Text style={styles.label}>Step 2 · Sign in</Text>
            <Text style={styles.title}>Welcome back</Text>
            <Pressable
              onPress={() => navigation.navigate("ChangeInstance")}
              style={({ pressed }) => [styles.instance, pressed && styles.instancePressed]}>
              <View style={styles.instanceIcon}>
                <Icon name="server" size={15} color={colors.accent} />
              </View>
              <Text style={styles.instanceHost} numberOfLines={1}>
                {host}
              </Text>
              <Text style={styles.instanceChange}>Change</Text>
            </Pressable>
          </View>

          {emailEnabled ? (
            <View style={styles.form}>
              <TextField
                label="Email"
                value={email}
                onChangeText={setEmail}
                placeholder="you@example.com"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                keyboardType="email-address"
                textContentType="username"
                returnKeyType="next"
                onSubmitEditing={() => passwordRef.current?.focus()}
                submitBehavior="submit"
              />
              <TextField
                ref={passwordRef}
                label="Password"
                value={password}
                onChangeText={setPassword}
                placeholder="Password"
                secureTextEntry
                autoComplete="current-password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={submit}
              />

              {error ? (
                <View style={[styles.message, styles.messageError]}>
                  <Icon name="circle-alert" size={16} color={colors.danger} />
                  <Text style={[styles.messageText, { color: colors.danger }]}>{error}</Text>
                </View>
              ) : null}
              {notice ? (
                <View style={styles.message}>
                  <Icon name="info" size={16} color={colors.muted} />
                  <Text style={styles.messageText}>{notice}</Text>
                </View>
              ) : null}

              <Button title="Sign in" onPress={submit} loading={busy} />
            </View>
          ) : (
            <View style={styles.message}>
              <Icon name="info" size={16} color={colors.muted} />
              <Text style={styles.messageText}>
                This instance doesn't use email sign-in. Other sign-in methods aren't in the mobile app yet.
              </Text>
            </View>
          )}

          {instance?.registrationPolicy === "open" ? (
            <Text style={styles.footnote}>New here? Create an account on the web at {host}, then sign in.</Text>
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
  // the web's sign-in page puts the crystal above its form the same way
  brand: {
    alignItems: "center",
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
  instance: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 10,
    marginTop: 6,
    paddingVertical: 6,
    paddingLeft: 6,
    paddingRight: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
    maxWidth: "100%",
  },
  instancePressed: {
    backgroundColor: colors.surface,
  },
  instanceIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accentBg,
  },
  instanceHost: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 14,
    fontWeight: "500",
  },
  instanceChange: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: "600",
  },
  form: {
    gap: space.lg,
  },
  message: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    padding: 14,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  messageError: {
    borderColor: alpha(colors.dangerStrong, 0.4),
    backgroundColor: colors.dangerBg,
  },
  messageText: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
    lineHeight: 20,
  },
  footnote: {
    ...type.small,
    color: colors.faint,
    textAlign: "center",
  },
}));
