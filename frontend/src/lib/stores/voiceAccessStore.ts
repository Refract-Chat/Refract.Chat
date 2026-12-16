import { SocketEventType, type IChannel } from "@refract-chat/sdk";

import { channelStore } from "./channelStore.ts";
import { createKeyedStore, type StoreSession } from "./dataStore.ts";
import { selectionStore } from "./selectionStore.ts";

/**
 * Voice channels this user was moved into without being able to see or join
 * them, by channel id, and whether each is hidden otherwise. While the access
 * lasts the channel is listed in its server (lib/stores/channelStore) and
 * permissions let them view and connect to it (hooks/usePermissions).
 *
 * It lasts while they are in the call: it ends if they have not joined it
 * within a minute, when they leave it, when the call finishes, or when the
 * server takes it back. A hidden channel then leaves the list, and closes if
 * it was open; `onRevoke` tells DataBootstrap, which drops its messages.
 */
export type VoiceAccess = Readonly<Record<number, boolean>>;

const NO_ACCESS: VoiceAccess = {};
const ALL = "all";
/** how long a move gives to join the call */
export const VOICE_ACCESS_GRACE_MS = 60_000;

const grants = createKeyedStore<typeof ALL, VoiceAccess>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
// the channels listed in their server for now: a read of the server's layout leaves them out, and keeps them
const listed = new Map<number, { serverId: number; channel: IChannel }>();
channelStore.keepChannels((serverId) =>
  [...listed.values()].filter((entry) => entry.serverId === serverId).map((entry) => entry.channel),
);
let sessionUserId: number | null = null;

type RevokeListener = (channelId: number) => void;
let revokeListener: RevokeListener | null = null;

const all = () => grants.get(ALL) ?? NO_ACCESS;

function stopTimer(channelId: number) {
  clearTimeout(timers.get(channelId));
  timers.delete(channelId);
}

function grant(channelId: number, serverId: number | undefined, channel: IChannel, hidden: boolean) {
  grants.set(ALL, { ...all(), [channelId]: hidden });
  // shown in its server's list while the access lasts
  if (serverId !== undefined) {
    listed.set(channelId, { serverId, channel });
    channelStore.add(serverId, channel);
  }
  stopTimer(channelId);
  timers.set(
    channelId,
    setTimeout(() => revoke(channelId), VOICE_ACCESS_GRACE_MS),
  );
}

function revoke(channelId: number) {
  const hidden = all()[channelId];
  if (hidden === undefined) return;
  const { [channelId]: _ended, ...rest } = all();
  grants.set(ALL, Object.keys(rest).length > 0 ? rest : NO_ACCESS);
  stopTimer(channelId);
  listed.delete(channelId);
  if (!hidden) return;
  if (selectionStore.channelId() === channelId) {
    selectionStore.setChannel(null);
    revokeListener?.(channelId);
  }
  const serverId = channelStore.serverOf(channelId);
  if (serverId) channelStore.remove(serverId, channelId);
}

function events({ userId }: StoreSession) {
  sessionUserId = userId;
  return {
    [SocketEventType.VOICE_MOVE_REQUESTED]: (event: {
      temporary?: boolean;
      hidden?: boolean;
      channel?: IChannel;
      channelId?: number;
      serverId?: number;
    }) => {
      if (!event?.temporary || !event.channel || !Number.isSafeInteger(event.channelId)) return;
      grant(
        event.channelId!,
        Number.isSafeInteger(event.serverId) ? event.serverId : undefined,
        event.channel,
        !!event.hidden,
      );
    },
    [SocketEventType.VOICE_ACCESS_REVOKED]: (event: { channelId?: number }) => {
      if (Number.isSafeInteger(event?.channelId)) revoke(event.channelId!);
    },
    // who is in each call follows these in lib/stores/liveChannelStore; here they only end the access
    [SocketEventType.CHANNEL_ROOM_FINISHED]: (data: { channelId?: number }) => {
      if (Number.isSafeInteger(data?.channelId)) revoke(data.channelId!);
    },
    // in the call: the access lasts until they leave it
    [SocketEventType.CHANNEL_PARTICIPANT_JOINED]: (data: { channelId?: number; user?: { id?: number } }) => {
      if (data?.user?.id === sessionUserId && Number.isSafeInteger(data?.channelId)) stopTimer(data.channelId!);
    },
    [SocketEventType.CHANNEL_PARTICIPANT_LEFT]: (data: { channelId?: number; userId?: number }) => {
      if (data?.userId === sessionUserId && Number.isSafeInteger(data?.channelId)) revoke(data.channelId!);
    },
  };
}

export const voiceAccessStore = {
  subscribe: grants.subscribe,
  /** every access held, the same object until one starts or ends */
  all,
  /** whether this user may view and connect to the channel for now */
  has: (channelId: number) => all()[channelId] !== undefined,
  revoke,

  onRevoke(listener: RevokeListener): () => void {
    revokeListener = listener;
    return () => {
      if (revokeListener === listener) revokeListener = null;
    };
  },
  events,

  /** on sign-out or account switch */
  clear() {
    grants.clear();
    timers.forEach(clearTimeout);
    timers.clear();
    listed.clear();
  },
};
