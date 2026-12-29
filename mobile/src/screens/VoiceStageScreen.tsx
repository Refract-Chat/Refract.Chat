import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChannelActivityIndicator } from "../components/ActivityIndicator";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { VideoTrack } from "@livekit/react-native";

import { ChannelType, type IChannel } from "@refract-chat/sdk";

import { Avatar } from "../components/Avatar";
import { UserPressable } from "../components/UserPressable";
import { useUserProfile } from "../contexts/UserProfileContext";
import { BotBadge } from "../components/BotBadge";
import { Button } from "../components/Button";
import { CallingIndicator } from "../components/CallingIndicator";
import { signalFor, WaveBars } from "../components/CallBar";
import { Icon, type IconName } from "../components/Icon";
import { BrandMark } from "../components/Logo";
import { Screen } from "../components/Screen";
import { NsfwChannelGate } from "../components/NsfwChannelGate";
import { SoundboardButton } from "../components/SoundboardSheet";
import { Text } from "../components/Text";
import { useVoiceUsers, VoiceFaces, type VoiceUser } from "../components/VoiceUsers";
import { useCall, type CallError, type CallParticipant, type TrackRef } from "../contexts/CallContext";
import { useData } from "../contexts/DataContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { privateChannelName } from "../lib/format";
import type { RootStackParamList } from "../navigation/types";
import { alpha, radius } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "VoiceStage">;

const GAP = 10;
const PADDING = 14;

const ERROR_TEXT: Record<string, string> = {
  insufficient_permissions: "You can't join this channel.",
  channel_full: "This channel is full.",
  channel_not_found: "This channel isn't there any more.",
};

function errorText(error: CallError): string {
  return ERROR_TEXT[error.code] ?? error.message;
}

/** One person, or one shared screen, on the stage. */
interface Tile {
  key: string;
  participant: CallParticipant;
  video: TrackRef | null;
  isScreen: boolean;
}

/**
 * A call, full screen: the web's ModernVoiceStage, laid out as a grid that
 * suits a phone. Opening it from a voice channel joins; opening it from the
 * call bar only looks.
 */
export function VoiceStageScreen({ navigation, route }: Props) {
  const { findChannel } = useData();
  const call = useCall();
  const channel =
    findChannel(route.params.channelId) ?? (call.channel?.id === route.params.channelId ? call.channel : null);
  return (
    <NsfwChannelGate
      key={route.params.channelId}
      channelId={route.params.channelId}
      serverId={route.params.serverId ?? channel?.serverId ?? null}
      fallbackChannel={channel}
      requireChannel
      onBack={() => navigation.goBack()}>
      <VoiceStageContent navigation={navigation} route={route} />
    </NsfwChannelGate>
  );
}

function VoiceStageContent({ navigation, route }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { channelId, join: joinOnArrival } = route.params;
  const insets = useSafeAreaInsets();
  const { user } = useSession();
  const { findChannel, servers, can, displayName, findUser } = useData();
  const call = useCall();

  const here = call.channelId === channelId;
  const channel: IChannel | undefined =
    findChannel(channelId) ?? (here && call.channel?.id === channelId ? call.channel : undefined);
  const isPrivate = channel?.type === ChannelType.PRIVATE;
  const serverId = channel?.serverId ?? null;
  const server = serverId !== null ? servers.find((entry) => entry.id === serverId) : undefined;
  const title = channel
    ? isPrivate
      ? privateChannelName(channel, user?.id ?? null)
      : (channel.name ?? "voice")
    : "Call";
  // a moved-into temporary channel isn't in the list, but the server let us in
  const allowed = here || !channel || can("connect", channel);
  const joining = call.joiningChannelId === channelId;
  const error = call.error?.channelId === channelId ? call.error : null;

  // joins once on arrival, as the web joins on selecting a voice channel
  const joined = useRef(false);
  useEffect(() => {
    if (joined.current || !joinOnArrival || here || !allowed) return;
    joined.current = true;
    void call.join(channelId, channel ?? null);
  }, [joinOnArrival, here, allowed, call, channelId, channel]);

  const signal = signalFor(call.quality, colors);

  return (
    <Screen>
      <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
        <Pressable onPress={() => navigation.goBack()} hitSlop={10} accessibilityLabel="Back" style={styles.back}>
          <Icon name="chevron-left" size={26} color={colors.text} />
        </Pressable>
        <CallingIndicator active={call.outgoingCallChannelId === channelId}>
          <View style={styles.headerIcon}>
            <Icon name={isPrivate ? "phone" : "volume-2"} size={17} color={colors.muted} />
          </View>
        </CallingIndicator>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {call.outgoingCallChannelId === channelId
              ? "Calling…"
              : isPrivate
                ? "Call"
                : (server?.name ?? "Voice channel")}
          </Text>
        </View>
        {here && call.status === "connected" ? <Icon name={signal.icon} size={16} color={signal.color} /> : null}
      </View>

      {call.notice && here ? (
        <Pressable onPress={call.dismissNotice} style={styles.notice}>
          <Icon name="info" size={15} color={colors.muted} />
          <Text style={styles.noticeText}>{call.notice}</Text>
          <Icon name="x" size={15} color={colors.faint} />
        </Pressable>
      ) : null}

      {here ? (
        <Stage serverId={serverId} displayName={displayName} findUser={findUser} />
      ) : (
        <Lobby
          channelId={channelId}
          serverId={serverId}
          title={title}
          isPrivate={isPrivate}
          allowed={allowed}
          joining={joining}
          error={error}
          inOtherCall={call.channelId !== null}
          onJoin={() => void call.join(channelId, channel ?? null)}
        />
      )}

      <ChannelActivityIndicator channelId={channelId} />
      {here ? <Controls bottom={insets.bottom} /> : null}
    </Screen>
  );
}

/** Before joining: who's there, and the way in. */
function Lobby({
  channelId,
  serverId,
  title,
  isPrivate,
  allowed,
  joining,
  error,
  inOtherCall,
  onJoin,
}: {
  channelId: number;
  serverId: number | null;
  title: string;
  isPrivate: boolean;
  allowed: boolean;
  joining: boolean;
  error: CallError | null;
  inOtherCall: boolean;
  onJoin: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const users = useVoiceUsers(channelId, serverId);
  const refused = !allowed || error?.code === "insufficient_permissions";

  return (
    <ScrollView contentContainerStyle={styles.lobby}>
      <Orb />
      <Text style={styles.lobbyTitle}>{isPrivate ? title : `#${title}`}</Text>
      {users.length > 0 ? (
        <View style={styles.lobbyPeople}>
          <VoiceFaces users={users} size={30} max={6} />
          <Text style={styles.lobbyMeta}>
            {users.length === 1 ? `${users[0].name} is here` : `${users.length} people are here`}
          </Text>
        </View>
      ) : (
        <Text style={styles.lobbyMeta}>Nobody's here yet.</Text>
      )}

      {joining ? (
        <View style={styles.lobbyStatus}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.lobbyMeta}>Joining…</Text>
        </View>
      ) : refused ? (
        <View style={styles.lobbyStatus}>
          <Icon name="lock" size={16} color={colors.faint} />
          <Text style={styles.lobbyMeta}>You can't join this channel.</Text>
        </View>
      ) : (
        <>
          {error ? <Text style={styles.error}>{errorText(error)}</Text> : null}
          <Button
            title={error ? "Try again" : inOtherCall ? "Switch to this call" : "Pull up a seat"}
            icon={error ? "refresh-cw" : "headphones"}
            onPress={onJoin}
            style={styles.join}
          />
        </>
      )}
    </ScrollView>
  );
}

/** The web stage's centre orb, standing in for the room while it's empty of video. */
function Orb() {
  const styles = useStyles();
  return (
    <View style={styles.orb}>
      <View style={styles.orbShine} />
      <BrandMark size={66} />
    </View>
  );
}

/** Everyone in the call, as tiles; tap one to bring it to the top. */
function Stage({
  serverId,
  displayName,
  findUser,
}: {
  serverId: number | null;
  displayName: ReturnType<typeof useData>["displayName"];
  findUser: ReturnType<typeof useData>["findUser"];
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const call = useCall();
  const { preferences } = usePreferences();
  const voiceUsers = useVoiceUsers(call.channelId ?? 0, serverId);
  const { width } = useWindowDimensions();
  const [focused, setFocused] = useState<string | null>(null);
  // your own front camera shows as a mirror would, unless turned off (the web's setting too)
  const mirrorSelf = call.cameraFacing === "user" && (preferences.mirrorCamera ?? true);

  const tiles = useMemo(() => {
    const list: Tile[] = [];
    for (const participant of call.participants) {
      // a shared screen gets a tile of its own, beside its sharer
      if (participant.screen) {
        list.push({ key: `${participant.identity}:screen`, participant, video: participant.screen, isScreen: true });
      }
      list.push({ key: participant.identity, participant, video: participant.camera, isScreen: false });
    }
    // screens first, then anyone on camera, then everyone else
    return list.sort((a, b) => Number(b.isScreen) - Number(a.isScreen) || Number(!!b.video) - Number(!!a.video));
  }, [call.participants]);

  const focusedTile = tiles.find((tile) => tile.key === focused) ?? null;
  const rest = tiles.filter((tile) => tile !== focusedTile);
  const half = (width - PADDING * 2 - GAP) / 2;
  const full = width - PADDING * 2;
  const connecting = call.status !== "connected" && call.status !== "reconnecting";

  const nameOf = (participant: CallParticipant) =>
    participant.userId !== null
      ? displayName(participant.userId, serverId, { username: participant.name })
      : participant.name;

  return (
    <ScrollView contentContainerStyle={styles.stage}>
      {connecting ? (
        <View style={styles.connecting}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.lobbyMeta}>{call.status === "authorizing" ? "Getting you in…" : "Connecting…"}</Text>
        </View>
      ) : null}
      {focusedTile ? (
        <StageTile
          tile={focusedTile}
          serverId={serverId}
          name={nameOf(focusedTile.participant)}
          user={focusedTile.participant.userId !== null ? findUser(focusedTile.participant.userId, serverId) : null}
          voiceUser={voiceUsers.find((entry) => entry.key === focusedTile.participant.identity)}
          mirror={focusedTile.participant.isLocal && !focusedTile.isScreen && mirrorSelf}
          width={full}
          height={focusedTile.isScreen ? (full * 9) / 16 : full}
          onPress={() => setFocused(null)}
        />
      ) : null}
      <View style={styles.grid}>
        {rest.map((tile) => (
          <StageTile
            key={tile.key}
            tile={tile}
            serverId={serverId}
            name={nameOf(tile.participant)}
            user={tile.participant.userId !== null ? findUser(tile.participant.userId, serverId) : null}
            voiceUser={voiceUsers.find((entry) => entry.key === tile.participant.identity)}
            mirror={tile.participant.isLocal && !tile.isScreen && mirrorSelf}
            width={tile.isScreen ? full : half}
            height={tile.isScreen ? (full * 9) / 16 : half * 1.1}
            onPress={() => setFocused(tile.key)}
          />
        ))}
      </View>
    </ScrollView>
  );
}

function StageTile({
  tile,
  serverId,
  name,
  user,
  voiceUser,
  mirror,
  width,
  height,
  onPress,
}: {
  tile: Tile;
  serverId: number | null;
  name: string;
  user: VoiceUser["user"];
  voiceUser: VoiceUser | undefined;
  mirror: boolean;
  width: number;
  height: number;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { participant, video, isScreen } = tile;
  const { openProfile, openActions } = useUserProfile();
  const { channelId } = useCall();
  const target = participant.userId !== null && user ? { userId: participant.userId, serverId, channelId, user } : null;
  const deafened = !!voiceUser?.deafened;
  const afk = !!voiceUser?.afk && !isScreen;
  const speaking = participant.isSpeaking && participant.micOn && !deafened && !isScreen;

  // As the web's VoiceStatusIcons: muted, deafened, on camera and sharing are all
  // drawn in the caption's own colour, and only speaking takes the accent.
  let state: { icon: IconName; text: string; live?: boolean };
  if (isScreen) state = { icon: "monitor", text: "Sharing their screen" };
  else if (deafened) state = { icon: "headphone-off", text: participant.micOn ? "Deafened" : "Muted and deafened" };
  else if (!participant.micOn) state = { icon: "mic-off", text: "Muted" };
  else if (speaking) state = { icon: "volume-2", text: "Speaking", live: true };
  else if (video) state = { icon: "video", text: "Camera on" };
  else state = { icon: "mic", text: "Listening" };

  return (
    <Pressable
      onPress={!video && target ? () => openProfile(target) : onPress}
      onLongPress={target ? () => openActions(target) : undefined}
      delayLongPress={350}
      accessibilityLabel={`${name}, ${afk ? "AFK, " : ""}${state.text}`}
      accessibilityHint="Tap the name for a profile, or hold for user actions"
      style={[styles.tile, { width, height }, speaking && styles.tileSpeaking]}>
      {video ? (
        <VideoTrack trackRef={video} style={styles.video} objectFit={isScreen ? "contain" : "cover"} mirror={mirror} />
      ) : (
        <View style={[styles.portrait, afk && styles.portraitAfk]}>
          <Avatar
            name={name}
            media={user?.icon}
            shape={user?.avatarShape}
            turbo={user?.turbo}
            size={Math.min(80, width * 0.45)}
          />
        </View>
      )}
      <UserPressable
        target={target}
        disabled={participant.userId === null}
        style={[styles.caption, video && styles.captionOverVideo]}>
        {speaking ? <WaveBars active /> : null}
        {afk ? <Icon name="keyboard-off" size={12} color={colors.muted} /> : null}
        <Text style={styles.captionName} numberOfLines={1}>
          {name}
          {participant.isLocal ? <Text style={styles.you}> you</Text> : null}
        </Text>
        {user?.isBot ? <BotBadge /> : null}
        {!participant.micOn ? <Icon name="mic-off" size={12} color={colors.muted} /> : null}
        {deafened ? <Icon name="headphone-off" size={12} color={colors.muted} /> : null}
        {state.icon !== "mic-off" && state.icon !== "headphone-off" ? (
          <Icon name={state.icon} size={12} color={state.live ? colors.accent : colors.muted} />
        ) : null}
      </UserPressable>
      {!video ? (
        <Text style={[styles.state, { color: state.live ? colors.accent : colors.faint }]} numberOfLines={1}>
          {state.text}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** The web call bar's buttons, full size. */
function Controls({ bottom }: { bottom: number }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const call = useCall();
  return (
    <View style={[styles.controls, { paddingBottom: Math.max(bottom, 12) }]}>
      <View style={styles.controlRow}>
        <Control
          icon={call.micEnabled ? "mic" : "mic-off"}
          label={call.micEnabled ? "Mute" : "Unmute"}
          off={!call.micEnabled}
          disabled={!call.canSpeak}
          onPress={() => void call.toggleMic()}
        />
        <Control
          icon={call.cameraEnabled ? "video" : "video-off"}
          label="Camera"
          off={!call.cameraEnabled}
          // still pressable, so it can say why the camera can't come on here
          dimmed={!call.canVideo}
          onPress={() => void call.toggleCamera()}
        />
        <Control
          icon={call.deafened ? "headphone-off" : "headphones"}
          label="Deafen"
          off={call.deafened}
          onPress={() => void call.toggleDeafen()}
        />
        <Control
          icon={call.speakerOn ? "speaker" : "ear"}
          label={call.speakerOn ? "Speaker" : "Phone"}
          onPress={() => void call.toggleSpeaker()}
        />
        {/* one of the call's controls, as in the web call bar's drawer, with the same glyph */}
        <SoundboardButton serverId={call.channel?.serverId ?? null}>
          {({ open, canPlay }) => (
            <Control icon="audio-lines" label="Sounds" name="Soundboard" dimmed={!canPlay} onPress={open} />
          )}
        </SoundboardButton>
      </View>
      <Pressable
        onPress={call.leave}
        accessibilityRole="button"
        style={({ pressed }) => [styles.leave, pressed && styles.leavePressed]}>
        <Icon name="phone-off" size={17} color={colors.dangerSoft} />
        <Text style={styles.leaveText}>Leave call</Text>
      </Pressable>
    </View>
  );
}

function Control({
  icon,
  label,
  name = label,
  off,
  disabled,
  dimmed,
  onPress,
}: {
  icon: IconName;
  label: string;
  /** what a screen reader calls it, where the label is cut short to fit */
  name?: string;
  off?: boolean;
  disabled?: boolean;
  /** looks unavailable but still answers a press */
  dimmed?: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityState={{ selected: !!off, disabled: !!disabled }}
      style={({ pressed }) => [
        styles.control,
        off && styles.controlOff,
        pressed && styles.controlPressed,
        (disabled || dimmed) && styles.controlDisabled,
      ]}>
      <Icon name={icon} size={19} color={off ? colors.dangerSoft : colors.text} />
      <Text style={[styles.controlLabel, off && { color: colors.dangerSoft }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors, type) => ({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    backgroundColor: colors.panel,
  },
  back: {
    padding: 2,
  },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: radius.lg,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    ...type.heading,
    fontSize: 17,
  },
  subtitle: {
    ...type.tiny,
    marginTop: 1,
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    margin: 12,
    marginBottom: 0,
    padding: 12,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.raised,
  },
  noticeText: {
    flex: 1,
    ...type.small,
  },
  lobby: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    padding: 32,
  },
  orb: {
    width: 92,
    height: 92,
    borderRadius: 46,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: alpha(colors.orbRim, 0.42),
    backgroundColor: colors.orb,
    overflow: "hidden",
    marginBottom: 6,
  },
  orbShine: {
    position: "absolute",
    top: 10,
    left: 14,
    width: 40,
    height: 30,
    borderRadius: 20,
    backgroundColor: alpha(colors.orbShine, 0.25),
  },
  lobbyTitle: {
    ...type.title,
    textAlign: "center",
  },
  lobbyPeople: {
    alignItems: "center",
    gap: 8,
  },
  lobbyMeta: {
    ...type.small,
    color: colors.faint,
    textAlign: "center",
  },
  lobbyStatus: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 10,
  },
  error: {
    color: colors.danger,
    fontSize: 14,
    textAlign: "center",
  },
  join: {
    alignSelf: "stretch",
    marginTop: 8,
  },
  stage: {
    padding: PADDING,
    gap: GAP,
  },
  connecting: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 8,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: GAP,
  },
  tile: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.secondary,
    overflow: "hidden",
    justifyContent: "flex-end",
  },
  tileSpeaking: {
    borderColor: colors.accent,
    borderBottomWidth: 3,
  },
  video: {
    ...StyleSheet.absoluteFill,
  },
  portrait: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    paddingBottom: 28,
  },
  portraitAfk: {
    opacity: 0.45,
  },
  caption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingBottom: 24,
  },
  captionOverVideo: {
    alignSelf: "flex-start",
    margin: 8,
    paddingVertical: 5,
    paddingHorizontal: 9,
    paddingBottom: 5,
    borderRadius: radius.pill,
    backgroundColor: alpha(colors.bg, 0.7),
  },
  captionName: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 13,
    fontWeight: "500",
  },
  you: {
    color: colors.faint,
    fontSize: 10,
  },
  state: {
    position: "absolute",
    left: 12,
    bottom: 8,
    fontSize: 11,
  },
  controls: {
    gap: 8,
    paddingTop: 10,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.raised,
  },
  controlRow: {
    flexDirection: "row",
    gap: 6,
  },
  control: {
    flex: 1,
    minHeight: 58,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: alpha(colors.border, 0.6),
    backgroundColor: alpha(colors.text, 0.03),
  },
  controlOff: {
    borderColor: colors.dangerSoftBorder,
    backgroundColor: colors.dangerSoftBg,
  },
  controlPressed: {
    backgroundColor: alpha(colors.accent, 0.15),
  },
  controlDisabled: {
    opacity: 0.4,
  },
  controlLabel: {
    color: colors.muted,
    fontSize: 10,
    fontWeight: "500",
  },
  leave: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.dangerSoftBorder,
    backgroundColor: colors.dangerSoftBg,
  },
  leavePressed: {
    backgroundColor: alpha(colors.leave, 0.33),
  },
  leaveText: {
    color: colors.dangerSoft,
    fontSize: 14,
    fontWeight: "600",
  },
}));
