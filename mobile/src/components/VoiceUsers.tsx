import React, { useMemo } from "react";
import { View } from "react-native";

import { isStreaming, type IUserFull } from "@refract-chat/sdk";

import { useCall } from "../contexts/CallContext";
import { useData } from "../contexts/DataContext";
import { useLivePresence } from "../contexts/LivePresenceContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { radius } from "../theme";
import { Avatar } from "./Avatar";
import { BotBadge } from "./BotBadge";
import { Icon } from "./Icon";
import { Text } from "./Text";
import { UserPressable } from "./UserPressable";

export interface VoiceUser {
  key: string;
  userId: number | null;
  serverId: number | null;
  channelId: number;
  name: string;
  user: IUserFull | null;
  isLocal: boolean;
  /** inactive for the server's voice AFK timer */
  afk: boolean;
  // only known for the call this device is in
  speaking: boolean;
  muted: boolean;
  deafened: boolean;
  video: boolean;
  screen: boolean;
}

/**
 * Who is in a voice channel. The call this device is in reads straight from
 * LiveKit, which knows who is talking; any other comes from the server's live
 * data, as web VoiceChannelEntry does.
 */
export function useVoiceUsers(channelId: number, serverId: number | null): VoiceUser[] {
  const call = useCall();
  const { liveUsers } = useLivePresence();
  const { displayName, findUser } = useData();
  // the room exists before it connects; until then the server's list is the better picture
  const connectedHere =
    call.channelId === channelId &&
    call.room !== null &&
    (call.status === "connected" || call.status === "reconnecting");
  const live = liveUsers(channelId);

  return useMemo(() => {
    if (connectedHere) {
      return call.participants.map((participant) => {
        const user = participant.userId !== null ? findUser(participant.userId, serverId) : null;
        const voiceUser = live.find((entry) => entry.guid === participant.identity);
        const deafened = participant.isLocal ? call.deafened : !!voiceUser?.isDeaf;
        // Deafening mutes your own microphone; for others the call record says, and a deafened bot may still play.
        const muted = !participant.micOn || (participant.isLocal ? deafened : !!voiceUser?.isMuted);
        return {
          key: participant.identity,
          userId: participant.userId,
          serverId,
          channelId,
          name:
            participant.userId !== null
              ? displayName(participant.userId, serverId, { username: participant.name })
              : participant.name,
          user,
          isLocal: participant.isLocal,
          afk: !!voiceUser?.isAfk,
          speaking: participant.isSpeaking && !muted,
          muted,
          deafened,
          video: participant.camera !== null,
          screen: participant.screen !== null,
        };
      });
    }
    return live.map((entry) => ({
      key: entry.guid ?? String(entry.id),
      userId: entry.id,
      serverId,
      channelId,
      name: displayName(entry.id, serverId, { username: entry.username }),
      user: findUser(entry.id, serverId),
      isLocal: false,
      afk: !!entry.isAfk,
      speaking: false,
      muted: entry.isMuted,
      deafened: entry.isDeaf,
      video: (entry.streams ?? []).some((stream) => stream.streamType === "webcam"),
      screen: isStreaming(entry),
    }));
  }, [connectedHere, call.participants, call.deafened, live, displayName, findUser, serverId, channelId]);
}

/** One person under a voice channel, as web VoiceChannelEntry draws them. */
export function VoiceUserRow({ entry }: { entry: VoiceUser }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const tone = entry.speaking ? colors.accent : colors.muted;
  return (
    <UserPressable
      target={
        entry.userId !== null && entry.user
          ? { userId: entry.userId, serverId: entry.serverId, channelId: entry.channelId, user: entry.user }
          : null
      }
      disabled={entry.userId === null}
      style={[styles.row, entry.afk && styles.rowAfk]}>
      <View style={[styles.ring, entry.speaking && styles.ringSpeaking]}>
        <Avatar
          name={entry.name}
          media={entry.user?.icon}
          shape={entry.user?.avatarShape}
          turbo={entry.user?.turbo}
          size={24}
        />
      </View>
      {/* before the name, as on the web: it is why the person is faded */}
      {entry.afk ? <Icon name="keyboard-off" size={13} color={colors.muted} /> : null}
      <Text style={[styles.name, entry.speaking && styles.nameSpeaking]} numberOfLines={1}>
        {entry.name}
      </Text>
      {entry.user?.isBot ? <BotBadge /> : null}
      {/* the web's VoiceStatusIcons: in its order, and in the row's own colour, which is the accent while speaking */}
      <View style={styles.icons}>
        {entry.muted ? <Icon name="mic-off" size={13} color={tone} /> : null}
        {entry.deafened ? <Icon name="headphone-off" size={13} color={tone} /> : null}
        {!entry.muted && entry.speaking ? <Icon name="volume-2" size={13} color={colors.accent} /> : null}
        {entry.video ? <Icon name="video" size={13} color={tone} /> : null}
        {entry.screen ? <Icon name="monitor" size={13} color={tone} /> : null}
      </View>
    </UserPressable>
  );
}

/** The people in a voice channel, indented beneath its row. */
export function VoiceUserList({ users }: { users: VoiceUser[] }) {
  const styles = useStyles();
  if (users.length === 0) return null;
  return (
    <View style={styles.list}>
      {users.map((entry) => (
        <VoiceUserRow key={entry.key} entry={entry} />
      ))}
    </View>
  );
}

/** A few overlapping faces for a call, as the web's server cards show them. */
export function VoiceFaces({
  users,
  size = 20,
  max = 4,
}: {
  users: Pick<VoiceUser, "key" | "name" | "user">[];
  size?: number;
  max?: number;
}) {
  const styles = useStyles();
  if (users.length === 0) return null;
  const shown = users.slice(0, max);
  return (
    <View style={styles.faces}>
      {shown.map((entry, index) => (
        <View
          key={entry.key}
          style={[styles.face, { marginLeft: index === 0 ? 0 : -size * 0.3, borderRadius: (size + 4) / 2 }]}>
          <Avatar
            name={entry.name}
            media={entry.user?.icon}
            shape={entry.user?.avatarShape}
            turbo={entry.user?.turbo}
            size={size}
          />
        </View>
      ))}
      {users.length > max ? <Text style={styles.more}>+{users.length - max}</Text> : null}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  list: {
    marginLeft: 22,
    marginBottom: 4,
    paddingLeft: 10,
    borderLeftWidth: 1,
    borderLeftColor: colors.line,
    gap: 2,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    minHeight: 34,
    paddingHorizontal: 6,
    borderRadius: radius.sm,
  },
  rowAfk: {
    opacity: 0.45,
  },
  ring: {
    borderRadius: 14,
    padding: 1,
    borderWidth: 2,
    borderColor: "transparent",
  },
  ringSpeaking: {
    borderColor: colors.accent,
  },
  name: {
    flex: 1,
    color: colors.muted,
    fontSize: 14,
  },
  nameSpeaking: {
    color: colors.accent,
  },
  icons: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  faces: {
    flexDirection: "row",
    alignItems: "center",
  },
  face: {
    padding: 2,
    backgroundColor: colors.panel,
  },
  more: {
    marginLeft: 4,
    color: colors.faint,
    fontSize: 11,
    fontWeight: "600",
  },
}));
