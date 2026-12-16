import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Pressable, StyleSheet, View } from "react-native";
import { Image } from "expo-image";

import { gifMediaUrl, type GifReference } from "@refract-chat/sdk";

import { usePreferences } from "../contexts/PreferencesContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { alpha, radius } from "../theme";
import { Text } from "./Text";

interface MessageGifProps {
  gif: GifReference;
  onLongPress?: () => void;
}

/** Provider GIFs use animated WebP, which needs Expo Image on both platforms. */
export function MessageGif({ gif, onLongPress }: MessageGifProps) {
  const styles = useStyles();
  const uri = gifMediaUrl(gif);

  if (!uri) {
    return (
      <View accessible accessibilityLabel="GIF unavailable" style={styles.unavailable}>
        <Text style={styles.caption}>GIF unavailable</Text>
      </View>
    );
  }

  return <PlayingGif key={uri} uri={uri} gif={gif} onLongPress={onLongPress} />;
}

function PlayingGif({ uri, gif, onLongPress }: MessageGifProps & { uri: string }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { preferences } = usePreferences();
  const imageRef = useRef<Image>(null);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [active, setActive] = useState(AppState.currentState === "active");
  const playing = active && (chosen ?? preferences.autoplayGifs ?? true);
  const scale = Math.min(1, 260 / gif.width, 200 / gif.height);
  const width = Math.max(1, Math.round(gif.width * scale));
  const height = Math.max(1, Math.round(gif.height * scale));

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => setActive(next === "active"));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (state !== "ready" || !imageRef.current) return;
    const update = playing ? imageRef.current.startAnimating() : imageRef.current.stopAnimating();
    // A virtualized message can unmount before the native command completes.
    void update.catch(() => undefined);
  }, [playing, state]);

  const label =
    state === "error"
      ? "GIF couldn't be loaded. Tap to retry"
      : state === "loading"
        ? "Loading GIF"
        : playing
          ? "Pause GIF"
          : "Play GIF";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: state === "loading" }}
      onPress={(event) => {
        event.stopPropagation();
        if (state === "error") {
          setState("loading");
          setAttempt((previous) => previous + 1);
        } else {
          setChosen(!playing);
        }
      }}
      onLongPress={
        onLongPress
          ? (event) => {
              event.stopPropagation();
              onLongPress();
            }
          : undefined
      }
      delayLongPress={350}
      style={[styles.box, { width, height }]}>
      {state !== "error" ? (
        <Image
          key={attempt}
          ref={imageRef}
          source={{ uri }}
          contentFit="contain"
          autoplay={playing}
          cachePolicy="disk"
          useAppleWebpCodec={false}
          style={StyleSheet.absoluteFill}
          onLoad={() => setState("ready")}
          onError={() => setState("error")}
        />
      ) : null}
      {state === "loading" ? <ActivityIndicator color={colors.muted} /> : null}
      {state === "error" ? (
        <Text style={styles.error}>GIF couldn't be loaded. Tap to retry.</Text>
      ) : (
        <View pointerEvents="none" style={styles.badge}>
          <Text style={styles.badgeText}>{playing ? "GIF" : "GIF · tap to play"}</Text>
        </View>
      )}
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  box: {
    marginTop: 4,
    maxWidth: "100%",
    borderRadius: radius.xl,
    overflow: "hidden",
    backgroundColor: colors.panel,
    alignItems: "center",
    justifyContent: "center",
  },
  unavailable: {
    marginTop: 4,
  },
  caption: {
    color: colors.faint,
    fontSize: 13,
  },
  error: {
    color: colors.muted,
    fontSize: 12,
    padding: 8,
    textAlign: "center",
  },
  badge: {
    position: "absolute",
    bottom: 6,
    left: 6,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: radius.sm,
    backgroundColor: alpha(colors.shadow, 0.7),
  },
  badgeText: {
    color: colors.white,
    fontSize: 10,
    fontWeight: "700",
  },
}));
