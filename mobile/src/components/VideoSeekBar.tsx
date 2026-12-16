import React, { useEffect, useRef, useState } from "react";
import { PanResponder, View, type PanResponderInstance } from "react-native";

import { makeStyles } from "../contexts/ThemeContext";
import { formatPlaybackTime, seekableDuration, seekTime } from "../lib/videoSeek";
import { alpha, radius } from "../theme";
import { Text } from "./Text";

/** How long the bar holds where it was let go, while the player catches up with the seek. */
const SETTLE_MS = 1000;
/** What the screen reader's swipe up or down moves by, as the buttons beside the bar do. */
const STEP_SECONDS = 10;

/**
 * The full-screen player's scrubber: touch or drag along it to move through
 * the video. The route keeps the player's native controls off, so without
 * this the only way through a video was ten seconds at a time. A video with
 * no length to seek along, such as a live stream, shows only its time.
 */
export function VideoSeekBar({
  time,
  duration: length,
  onSeek,
  disabled = false,
}: {
  time: number;
  duration: number;
  onSeek: (seconds: number) => void;
  disabled?: boolean;
}) {
  const styles = useStyles();
  const duration = seekableDuration(length);
  const playing = Number.isFinite(time) ? time : 0;
  const [width, setWidth] = useState(0);
  // where the finger is, and then where it let go until the player gets there
  const [scrub, setScrub] = useState<number | null>(null);
  const [settling, setSettling] = useState<number | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useRef(0);
  const latest = useRef({ onSeek, width, duration, disabled });
  latest.current = { onSeek, width, duration, disabled };
  const position = Math.min(duration || Infinity, Math.max(0, scrub ?? settling ?? playing));

  const commit = useRef((target: number) => {
    setScrub(null);
    latest.current.onSeek(target);
    setSettling(target);
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setSettling(null), SETTLE_MS);
  }).current;
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  const responder = useRef<PanResponderInstance | null>(null);
  if (!responder.current) {
    const at = (x: number) => seekTime(x, latest.current.width, latest.current.duration);
    responder.current = PanResponder.create({
      onStartShouldSetPanResponder: () => !latest.current.disabled && latest.current.duration > 0,
      // a drag that began here keeps going here, even across the swipe-back areas
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        start.current = event.nativeEvent.locationX;
        setScrub(at(start.current));
      },
      onPanResponderMove: (_event, gesture) => setScrub(at(start.current + gesture.dx)),
      onPanResponderRelease: (_event, gesture) => commit(at(start.current + gesture.dx)),
      onPanResponderTerminate: () => setScrub(null),
    });
  }

  if (!duration) return <Text style={styles.time}>{formatPlaybackTime(playing)}</Text>;
  const percent = `${(position / duration) * 100}%` as const;
  return (
    <View style={styles.row}>
      <Text style={styles.time}>{formatPlaybackTime(position)}</Text>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Seek"
        accessibilityState={{ disabled }}
        accessibilityValue={{ text: `${formatPlaybackTime(position)} of ${formatPlaybackTime(duration)}` }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => {
          if (disabled) return;
          const step = event.nativeEvent.actionName === "increment" ? STEP_SECONDS : -STEP_SECONDS;
          commit(Math.min(duration, Math.max(0, position + step)));
        }}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        style={styles.track}
        {...responder.current.panHandlers}>
        {/* only the track takes touches, so a touch's position is measured along it */}
        <View pointerEvents="none" style={styles.rail}>
          <View style={[styles.fill, { width: percent }]} />
        </View>
        <View pointerEvents="none" style={[styles.thumb, scrub !== null && styles.thumbHeld, { left: percent }]} />
      </View>
      <Text style={styles.time}>{formatPlaybackTime(duration)}</Text>
    </View>
  );
}

const THUMB = 14;

const useStyles = makeStyles((colors) => ({
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16 },
  time: { color: colors.muted, fontSize: 12, fontVariant: ["tabular-nums"], minWidth: 36, textAlign: "center" },
  // tall enough to take a thumb, though only the rail in the middle shows
  track: { flex: 1, height: 36, justifyContent: "center" },
  rail: { height: 4, borderRadius: radius.pill, backgroundColor: alpha(colors.white, 0.25), overflow: "hidden" },
  fill: { height: "100%", backgroundColor: colors.accent },
  thumb: {
    position: "absolute",
    width: THUMB,
    height: THUMB,
    marginLeft: -THUMB / 2,
    borderRadius: THUMB / 2,
    backgroundColor: colors.accent,
  },
  thumbHeld: { transform: [{ scale: 1.3 }] },
}));
