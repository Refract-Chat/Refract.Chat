import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, BackHandler, Pressable, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { WebView } from "react-native-webview";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Text } from "../components/Text";
import { VideoSeekBar } from "../components/VideoSeekBar";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { confirmStopDownload, useAttachmentActions, useAttachmentDownload } from "../hooks/useAttachmentDownload";
import { useCacheOwner } from "../hooks/useCacheOwner";
import { useSwipeBack } from "../hooks/useSwipeBack";
import { downloadProgress } from "../lib/attachmentDownloads";
import { isAudioMedia, playbackUri, playerPage, type PlayerMessage } from "../lib/media";
import type { RootStackParamList } from "../navigation/types";
import { alpha } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "VideoPlayer">;
// The package's default `P = undefined` collapses its props to `never`.
type PageView = WebView<object>;

// MediaError codes, so a failure names its cause
const MEDIA_ERRORS: Record<number, string> = { 2: "network", 3: "decode", 4: "format not supported" };

/**
 * The attachment player on both platforms: one `<video>` in a web view, so
 * WebM and Ogg play as uploaded on iPhone too, with nothing converted on the
 * server. The page has no controls of its own; the app draws them.
 */
export function VideoPlayerScreen({ navigation, route }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { token } = useSession();
  const cacheOwner = useCacheOwner();
  const { media } = route.params;
  const audio = isAudioMedia(media);
  const [page, setPage] = useState<{ page: string; readAccess: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [state, setState] = useState({ time: 0, duration: 0, playing: false });
  const web = useRef<PageView>(null);
  const closing = useRef(false);
  const run = useCallback((command: string) => web.current?.injectJavaScript(`player.${command}; true;`), []);
  const pause = useCallback(() => run("pause()"), [run]);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    pause();
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.navigate("Main", { screen: "Friends" });
  }, [navigation, pause]);
  const swipe = useSwipeBack(close, "slide_from_bottom");

  useEffect(() => {
    let cancelled = false;
    setPage(null);
    setLoading(true);
    setLoadError(null);
    const load = async () => {
      if (!cacheOwner) throw new Error("The session is no longer available.");
      const uri = await playbackUri(cacheOwner, token, media);
      if (!uri) throw new Error("This attachment has no address.");
      if (!cancelled && !closing.current) setPage(playerPage(cacheOwner, uri));
    };
    void load().catch((caught) => {
      if (!cancelled) setLoadError(caught instanceof Error ? caught.message : "download failed");
    });
    return () => {
      cancelled = true;
    };
  }, [cacheOwner, token, media]);

  useFocusEffect(
    useCallback(() => {
      closing.current = false;
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        close();
        return true;
      });
      return () => {
        back.remove();
        pause();
      };
    }, [pause, close]),
  );

  // The app may run in the background for calls, so a playing page would keep playing.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") pause();
    });
    return () => subscription.remove();
  }, [pause]);

  const onMessage = (data: string) => {
    const message = JSON.parse(data) as PlayerMessage;
    if (message.type === "error") {
      setLoadError(`player: ${MEDIA_ERRORS[message.code ?? 0] ?? `error ${message.code}`}`);
      return;
    }
    setLoading(false);
    setState(message);
  };
  const seek = (seconds: number) => {
    run(`seek(${Number(seconds) || 0})`);
    setState((current) => ({ ...current, time: seconds }));
  };
  // one that won't play here can still be saved, to open in another app
  const fileActions = useAttachmentActions();
  const download = useAttachmentDownload(media.guid);
  const saveFile = () => {
    pause();
    fileActions.save(media);
  };

  return (
    <Animated.View style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom }, swipe.style]}>
      <GestureDetector gesture={swipe.headerGesture}>
        <View style={styles.bar}>
          <Text style={styles.title} numberOfLines={1}>
            {media.filename ?? (audio ? "Audio" : "Video")}
          </Text>
          <Pressable onPress={close} hitSlop={10} accessibilityLabel="Close player" style={styles.close}>
            <Icon name="x" size={22} color={colors.text} />
          </Pressable>
        </View>
      </GestureDetector>
      <GestureDetector gesture={swipe.edgeGesture}>
        <View style={styles.content} collapsable={false}>
          {loadError ? (
            <View style={styles.failure}>
              <Icon name="video-off" size={32} color={colors.muted} />
              <Text style={styles.error}>This file couldn't be played ({loadError}).</Text>
              <Button
                title={download ? downloadProgress(download) : "Save file"}
                variant="ghost"
                icon={download ? "x" : "download"}
                onPress={download ? () => confirmStopDownload(media) : saveFile}
              />
            </View>
          ) : (
            <>
              {page ? (
                <WebView<object>
                  ref={web}
                  source={{ uri: page.page }}
                  originWhitelist={["file://*"]}
                  allowingReadAccessToURL={page.readAccess}
                  allowFileAccess
                  allowsInlineMediaPlayback
                  mediaPlaybackRequiresUserAction={false}
                  allowsPictureInPictureMediaPlayback={false}
                  scrollEnabled={false}
                  bounces={false}
                  style={styles.web}
                  onMessage={({ nativeEvent }) => onMessage(nativeEvent.data)}
                  onError={({ nativeEvent }) => setLoadError(nativeEvent.description || "page failed")}
                  onContentProcessDidTerminate={() => setLoadError("player stopped")}
                  onRenderProcessGone={() => setLoadError("player stopped")}
                />
              ) : null}
              {audio ? (
                <View pointerEvents="none" style={styles.overlay}>
                  <Icon name="headphones" size={64} color={colors.muted} />
                </View>
              ) : null}
              {loading ? (
                <View pointerEvents="none" style={styles.overlay}>
                  <ActivityIndicator color={colors.accent} accessibilityLabel="Loading" />
                </View>
              ) : null}
            </>
          )}
        </View>
      </GestureDetector>
      {!loadError ? (
        <>
          <VideoSeekBar time={state.time} duration={state.duration} onSeek={seek} disabled={loading} />
          <View style={styles.controls}>
            <Button
              title="−10s"
              variant="ghost"
              onPress={() => seek(Math.max(0, state.time - 10))}
              disabled={loading}
            />
            <Button
              title={state.playing ? "Pause" : "Play"}
              icon={state.playing ? undefined : "play"}
              variant="ghost"
              disabled={loading}
              onPress={() => (state.playing ? pause() : run("play()"))}
            />
            <Button
              title="+10s"
              variant="ghost"
              onPress={() => seek(state.duration ? Math.min(state.duration, state.time + 10) : state.time + 10)}
              disabled={loading}
            />
          </View>
        </>
      ) : null}
    </Animated.View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  screen: {
    flex: 1,
    backgroundColor: colors.black,
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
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
  content: {
    flex: 1,
    justifyContent: "center",
  },
  controls: { flexDirection: "row", alignItems: "center", justifyContent: "center", padding: 8, gap: 8 },
  web: {
    flex: 1,
    backgroundColor: colors.black,
  },
  overlay: {
    position: "absolute",
    alignSelf: "center",
  },
  failure: {
    alignItems: "center",
    gap: 16,
    padding: 24,
  },
  error: {
    ...type.body,
    color: colors.muted,
    textAlign: "center",
  },
}));
