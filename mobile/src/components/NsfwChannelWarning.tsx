import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { usePreferences } from "../contexts/PreferencesContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Text } from "./Text";

export function NsfwChannelWarning({ onAccept }: { onAccept: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { updatePreferences } = usePreferences();
  const [alwaysShow, setAlwaysShow] = useState(false);
  return (
    <View style={styles.wrapper}>
      <View style={styles.content}>
        <Icon name="shield-alert" size={48} color={colors.muted} />
        <Text style={styles.title}>This channel is 18+</Text>
        <Text style={styles.detail}>This channel may contain NSFW content. You must be 18 or older to view it.</Text>
        <Button
          title="I'm 18 or older....view channel"
          onPress={() => {
            if (alwaysShow) updatePreferences({ alwaysShowNsfwChannels: true });
            onAccept();
          }}
        />
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: alwaysShow }}
          onPress={() => setAlwaysShow((value) => !value)}
          style={styles.checkbox}>
          <View style={styles.box}>{alwaysShow ? <Icon name="check" size={18} color={colors.text} /> : null}</View>
          <Text>Always show 18+ channels</Text>
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  wrapper: { flex: 1, justifyContent: "center", alignItems: "center", padding: 24 },
  content: { width: "100%", maxWidth: 380, alignItems: "center", gap: 22 },
  title: { ...type.heading, color: colors.text, fontSize: 26, textAlign: "center" },
  detail: { color: colors.muted, textAlign: "center", lineHeight: 23 },
  checkbox: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10 },
  box: {
    width: 22,
    height: 22,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
}));
