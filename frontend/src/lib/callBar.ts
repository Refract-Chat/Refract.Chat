/**
 * What the call bar says of the call: whether it shows, how the call is
 * titled, how far along its connection is, and whether its soundboard can be
 * used. The call bar (components/shell/FloatingCallBar) reads these, and so
 * does local control (components/LocalControlBridge), which reports the same
 * call to programs outside the app: one answer for both, so they cannot drift.
 * Kept free of React so it can be tested on its own.
 */
import { ChannelType, type ChannelPermission, type IChannel } from "@refract-chat/sdk";

export type CallStatus = "connecting" | "connected" | "reconnecting";

interface CallConnection {
  connectedChannelId: number | null;
  isConnected: boolean;
  isLoading: boolean;
  connectionState: string;
}

/** whether there is a call to show: one that is connected, joining, or finding its way back */
export const hasCall = ({ connectedChannelId, isConnected, isLoading, connectionState }: CallConnection): boolean =>
  connectedChannelId != null && (isConnected || isLoading || connectionState !== "disconnected");

/** where the call's connection is at, as the bar's status line words it */
export const callStatus = (isConnected: boolean, connectionState: string): CallStatus =>
  isConnected ? "connected" : connectionState === "reconnecting" ? "reconnecting" : "connecting";

/** the call's own name: a channel's, or for a private call its title or the people in it */
export function callName(channel: IChannel | undefined, currentUserId: number | undefined): string | undefined {
  if (channel?.type !== ChannelType.PRIVATE) return channel?.name ?? undefined;
  return (
    channel.name ||
    channel.members
      ?.filter((member) => member.userId !== currentUserId)
      .map((member) => member.user?.displayName || member.user?.username)
      .filter(Boolean)
      .join(", ") ||
    "Private call"
  );
}

/**
 * What the bar titles the call: its name, else the name it last had (a
 * channel leaves the lists for a moment while they are read again), else the
 * room's.
 */
export const callTitle = (name: string | undefined, lastName: string | null, roomName: string | null): string =>
  name || lastName || roomName || "Voice call";

/** the soundboard of a call's channel: whose sounds it plays, and whether this user may play them there */
export interface CallSoundboard {
  channelId: number;
  serverId: number;
  allowed: boolean;
}

/**
 * The soundboard a call in `channel` has: a server voice channel's, usable
 * with the `speak` and `use_soundboard` permissions in it. A private call has
 * none, and neither has a channel that is not held right now (null).
 */
export function callSoundboard(
  channel: IChannel | undefined,
  hasChannelPermission: (permission: ChannelPermission, channelId: number) => boolean,
): CallSoundboard | null {
  if (channel?.type !== ChannelType.SERVER_VOICE) return null;
  return {
    channelId: channel.id,
    serverId: channel.serverId,
    allowed: hasChannelPermission("speak", channel.id) && hasChannelPermission("use_soundboard", channel.id),
  };
}

/** whether the bar's soundboard button can be pressed: the call is connected, and its channel lets this user */
export const canUseCallSoundboard = (soundboard: CallSoundboard | null, isConnected: boolean): boolean =>
  isConnected && !!soundboard?.allowed;
