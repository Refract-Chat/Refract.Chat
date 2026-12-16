import React, { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon, type IconName } from "../components/Icon";
import { Text } from "../components/Text";
import { ZoomableImage } from "../components/ZoomableImage";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { IMAGE_ACTION_DONE, useImageActions, type ImageAction } from "../hooks/useImageActions";
import type { RootStackParamList } from "../navigation/types";
import { alpha } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "ImageViewer">;

const ACTIONS: { action: ImageAction; label: string; icon: IconName; hint: string }[] = [
  { action: "save", label: "Save", icon: "download", hint: "Saves this picture to your photos" },
  { action: "copy", label: "Copy", icon: "copy", hint: "Copies this picture" },
  { action: "share", label: "Share", icon: "share", hint: "Shares this picture with another app" },
];

// how long "Saved to your photos" stays up
const NOTICE_MS = 2500;

/**
 * An attachment, full screen. Pinch to zoom, drag it when zoomed, double tap
 * to zoom in and out; tap to close. Along the bottom, the picture can be saved
 * to this phone's photos, copied, or shared with another app.
 *
 * What happened is said here rather than in the app's banner, which sits
 * beneath this screen: it is shown over everything else, as a modal.
 */
export function ImageViewerScreen({ navigation, route }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { source, title } = route.params;
  const insets = useSafeAreaInsets();
  const [notice, setNotice] = useState<string | null>(null);
  const { run, busy } = useImageActions((action) => setNotice(IMAGE_ACTION_DONE[action].title));

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const picture = { uri: source.uri ?? "", headers: source.headers, filename: title };

  return (
    <View style={styles.screen}>
      <ZoomableImage source={source} onClose={() => navigation.goBack()} />
      <View style={[styles.bar, { paddingTop: insets.top + 8 }]}>
        <Text style={styles.title} numberOfLines={1}>
          {title ?? ""}
        </Text>
        <Pressable onPress={() => navigation.goBack()} hitSlop={10} accessibilityLabel="Close" style={styles.close}>
          <Icon name="x" size={22} color={colors.text} />
        </Pressable>
      </View>
      {picture.uri ? (
        <View style={[styles.actions, { paddingBottom: insets.bottom + 10 }]} pointerEvents="box-none">
          {notice ? (
            <View style={styles.notice} accessibilityLiveRegion="polite">
              <Icon name="check" size={16} color={colors.text} />
              <Text style={styles.noticeText}>{notice}</Text>
            </View>
          ) : null}
          <View style={styles.buttons}>
            {ACTIONS.map(({ action, label, icon, hint }) => (
              <Pressable
                key={action}
                onPress={() => {
                  setNotice(null);
                  void run(action, picture);
                }}
                disabled={busy !== null}
                accessibilityRole="button"
                accessibilityLabel={`${label} picture`}
                accessibilityHint={hint}
                accessibilityState={{ disabled: busy !== null, busy: busy === action }}
                style={({ pressed }) => [
                  styles.button,
                  pressed && styles.buttonPressed,
                  busy !== null && busy !== action && styles.buttonWaiting,
                ]}>
                {busy === action ? (
                  <ActivityIndicator size="small" color={colors.text} />
                ) : (
                  <Icon name={icon} size={20} color={colors.text} />
                )}
                <Text style={styles.buttonLabel}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  screen: {
    flex: 1,
    backgroundColor: alpha(colors.black, 0.95),
  },
  bar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 10,
    backgroundColor: alpha(colors.black, 0.5),
  },
  title: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
    fontWeight: "500",
  },
  close: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: alpha(colors.white, 0.12),
  },
  actions: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    gap: 10,
    paddingTop: 10,
    paddingHorizontal: 16,
  },
  buttons: {
    flexDirection: "row",
    gap: 10,
    padding: 6,
    borderRadius: 26,
    backgroundColor: alpha(colors.black, 0.6),
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 40,
    paddingHorizontal: 16,
    borderRadius: 20,
    backgroundColor: alpha(colors.white, 0.12),
  },
  buttonPressed: {
    backgroundColor: alpha(colors.white, 0.24),
  },
  buttonWaiting: {
    opacity: 0.5,
  },
  buttonLabel: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "500",
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 18,
    backgroundColor: alpha(colors.black, 0.75),
  },
  noticeText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "500",
  },
}));
