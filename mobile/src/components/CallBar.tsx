import React from "react";
import { Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { ConnectionQuality } from "livekit-client";

import { ChannelType } from "@refract-chat/sdk";

import { useCall, type CallStatus } from "../contexts/CallContext";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { privateChannelName } from "../lib/format";
import type { RootNavigation } from "../navigation/types";
import { alpha, radius, type Palette } from "../theme";
import { Icon, type IconName } from "./Icon";
import { CallingIndicator } from "./CallingIndicator";
import { Text } from "./Text";

export const CALL_BAR_HEIGHT = 56;

const STATUS_TEXT: Record<CallStatus, string> = {
  idle: "Joining…",
  connecting: "Connecting…",
  authorizing: "Joining…",
  connected: "Voice connected",
  reconnecting: "Reconnecting…",
};

/** the connection's health as the web call bar's signal icon */
export function signalFor(quality: ConnectionQuality, colors: Palette): { icon: IconName; color: string } {
  switch (quality) {
    case ConnectionQuality.Excellent:
      return { icon: "signal-high", color: colors.pingGood };
    case ConnectionQuality.Good:
      return { icon: "signal-medium", color: colors.pingFair };
    case ConnectionQuality.Poor:
    case ConnectionQuality.Lost:
      return { icon: "signal-low", color: colors.pingPoor };
    default:
      return { icon: "signal-medium", color: colors.faint };
  }
}

/** The bars beside a call's name: lit while anyone is talking. */
export function WaveBars({ active }: { active: boolean }) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={styles.wave}>
      {[5, 12, 8].map((height, index) => (
        <View
          key={index}
          style={[styles.waveBar, { height, backgroundColor: active ? colors.accent : colors.border }]}
        />
      ))}
    </View>
  );
}

/**
 * The call you're in, wherever you are in the app: the web's floating call
 * bar, cut down to what fits beside a thumb. Tapping it opens the call.
 */
export function CallBar({ style }: { style?: StyleProp<ViewStyle> }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const call = useCall();
  const navigation = useNavigation<RootNavigation>();
  const { displayName } = useData();
  const { user } = useSession();

  const channelId = call.channelId;
  if (channelId === null) return null;

  const channel = call.channel;
  const isPrivate = channel?.type === ChannelType.PRIVATE;
  const title = channel
    ? isPrivate
      ? privateChannelName(channel, user?.id ?? null)
      : (channel.name ?? "voice")
    : "Call";
  const others = call.participants.filter((participant) => !participant.isLocal);
  const names = others
    .slice(0, 2)
    .map((participant) =>
      participant.userId !== null
        ? displayName(participant.userId, channel?.serverId ?? null, { username: participant.name })
        : participant.name,
    );
  const who =
    call.status === "connected" && names.length > 0
      ? ` · ${names.join(", ")}${others.length > 2 ? ` +${others.length - 2}` : ""}`
      : "";
  const signal = signalFor(call.quality, colors);
  const anyoneTalking = call.participants.some((participant) => participant.isSpeaking);

  return (
    <View style={[styles.bar, style]}>
      <Pressable
        onPress={() => navigation.navigate("VoiceStage", { channelId })}
        accessibilityRole="button"
        accessibilityLabel={`Open call in ${title}`}
        style={styles.summary}>
        <CallingIndicator active={call.outgoingCallChannelId === channelId}>
          {call.outgoingCallChannelId === channelId ? (
            <Icon name="phone" size={17} color={colors.accent} />
          ) : (
            <WaveBars active={anyoneTalking} />
          )}
        </CallingIndicator>
        <View style={styles.text}>
          <Text style={styles.title} numberOfLines={1}>
            {isPrivate ? title : `#${title}`}
          </Text>
          <Text style={styles.status} numberOfLines={1}>
            {call.outgoingCallChannelId === channelId ? "Calling…" : STATUS_TEXT[call.status]}
            {who}
          </Text>
        </View>
        {call.status === "connected" ? <Icon name={signal.icon} size={14} color={signal.color} /> : null}
      </Pressable>
      <Pressable
        onPress={() => void call.toggleMic()}
        accessibilityRole="button"
        accessibilityLabel={call.micEnabled ? "Mute" : "Unmute"}
        accessibilityState={{ selected: !call.micEnabled }}
        style={({ pressed }) => [styles.button, !call.micEnabled && styles.buttonOff, pressed && styles.pressed]}>
        <Icon
          name={call.micEnabled ? "mic" : "mic-off"}
          size={17}
          color={call.micEnabled ? colors.text : colors.dangerSoft}
        />
      </Pressable>
      <Pressable
        onPress={call.leave}
        accessibilityRole="button"
        accessibilityLabel="Leave call"
        style={({ pressed }) => [styles.button, styles.leave, pressed && styles.pressed]}>
        <Icon name="phone-off" size={17} color={colors.dangerSoft} />
      </Pressable>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: CALL_BAR_HEIGHT,
    paddingLeft: 12,
    paddingRight: 8,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    borderTopColor: colors.highlight,
    backgroundColor: colors.glass,
    shadowColor: colors.shadow,
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12,
  },
  summary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
    height: "100%",
  },
  wave: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    width: 14,
  },
  waveBar: {
    width: 3,
    borderRadius: 2,
  },
  text: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "600",
  },
  status: {
    color: colors.faint,
    fontSize: 11,
    marginTop: 1,
  },
  button: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: alpha(colors.border, 0.6),
    backgroundColor: alpha(colors.text, 0.03),
    alignItems: "center",
    justifyContent: "center",
  },
  buttonOff: {
    borderColor: colors.dangerSoftBorder,
    backgroundColor: colors.dangerSoftBg,
  },
  leave: {
    borderColor: colors.dangerSoftBorder,
    backgroundColor: colors.dangerSoftBg,
  },
  pressed: {
    opacity: 0.75,
  },
}));
