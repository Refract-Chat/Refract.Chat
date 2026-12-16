import React, { useEffect, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, View, type TextStyle } from "react-native";
import * as Clipboard from "expo-clipboard";

import { findCodeLanguage } from "@refract-chat/sdk";
import { highlightCode, type CodeTokenKind } from "@refract-chat/sdk/highlight";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { alpha, radius, type Palette } from "../theme";
import { Icon } from "./Icon";
import { Text } from "./Text";

const MONOSPACE = Platform.select({ ios: "Menlo", default: "monospace" });

/**
 * Each kind of token's look, as the web colours code (frontend/src/styles/theme.css,
 * the --code-* variables): a dark set, and a light one for light themes.
 */
function tokenStyles(colors: Palette): Record<CodeTokenKind, TextStyle> {
  const tone = colors.light
    ? {
        keyword: "#cf222e",
        builtin: "#0550ae",
        type: "#953800",
        function: "#8250df",
        variable: "#953800",
        constant: "#0550ae",
        string: "#0a3069",
        regexp: "#116329",
        comment: "#6e7781",
        meta: "#0550ae",
        tag: "#116329",
        attribute: "#0550ae",
        operator: "#cf222e",
        addition: "#116329",
        deletion: "#82071e",
      }
    : {
        keyword: "#c792ea",
        builtin: "#82aaff",
        type: "#ffcb6b",
        function: "#82aaff",
        variable: "#f07178",
        constant: "#f78c6c",
        string: "#c3e88d",
        regexp: "#89ddff",
        comment: alpha(colors.text, 0.45),
        meta: "#89ddff",
        tag: "#f07178",
        attribute: "#ffcb6b",
        operator: "#89ddff",
        addition: "#c3e88d",
        deletion: "#f07178",
      };
  return {
    keyword: { color: tone.keyword },
    builtin: { color: tone.builtin },
    type: { color: tone.type },
    function: { color: tone.function },
    variable: { color: tone.variable },
    constant: { color: tone.constant },
    number: { color: tone.constant },
    string: { color: tone.string },
    regexp: { color: tone.regexp },
    comment: { color: tone.comment, fontStyle: "italic" },
    meta: { color: tone.meta },
    tag: { color: tone.tag },
    attribute: { color: tone.attribute },
    operator: { color: tone.operator },
    punctuation: { color: alpha(colors.text, 0.7) },
    heading: { color: tone.function, fontWeight: "600" },
    emphasis: { fontStyle: "italic" },
    strong: { fontWeight: "600" },
    link: { color: tone.regexp, textDecorationLine: "underline" },
    addition: { color: tone.addition },
    deletion: { color: tone.deletion },
  };
}

const tokenStylesFor = new WeakMap<Palette, Record<CodeTokenKind, TextStyle>>();

/**
 * A fenced code block in a message, as the web shows one: its language above,
 * a copy button, and the code in colour (the SDK's highlighting, so both
 * clients agree), scrolled sideways rather than wrapped.
 */
export function CodeBlock({ language, code }: { language: string | null; code: string }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [copied, setCopied] = useState(false);
  const tokens = useMemo(() => highlightCode(code, findCodeLanguage(language)?.id ?? null), [code, language]);
  let kinds = tokenStylesFor.get(colors);
  if (!kinds) {
    kinds = tokenStyles(colors);
    tokenStylesFor.set(colors, kinds);
  }

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const label = findCodeLanguage(language)?.label ?? language ?? "code";
  return (
    <View style={styles.block}>
      <View style={styles.header}>
        <Text style={styles.language}>{label.toUpperCase()}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copied ? "Code copied" : "Copy code"}
          hitSlop={10}
          onPress={() =>
            void Clipboard.setStringAsync(code)
              .then(() => setCopied(true))
              .catch(() => undefined)
          }>
          <Icon name={copied ? "check" : "copy"} size={14} color={alpha(colors.text, 0.45)} />
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        <Text style={styles.code} selectable>
          {tokens
            ? tokens.map((token, index) =>
                token.kind ? (
                  <Text key={index} style={kinds[token.kind]}>
                    {token.text}
                  </Text>
                ) : (
                  token.text
                ),
              )
            : code}
        </Text>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  block: {
    marginVertical: 4,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: alpha(colors.text, 0.15),
    backgroundColor: alpha(colors.text, 0.05),
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderBottomWidth: 1,
    borderBottomColor: alpha(colors.text, 0.1),
  },
  language: {
    fontSize: 10,
    letterSpacing: 0.6,
    color: alpha(colors.text, 0.4),
  },
  scroll: {
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  code: {
    fontFamily: MONOSPACE,
    fontSize: 12.5,
    lineHeight: 19,
    color: alpha(colors.text, 0.9),
  },
}));
