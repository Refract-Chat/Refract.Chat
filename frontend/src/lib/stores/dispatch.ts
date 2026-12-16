import { SocketEventType, type SocketEventValue } from "@refract-chat/sdk";

import { batchStores, type DataStore, type StoreSession } from "./dataStore.ts";

/**
 * Who answers each socket event. Every event the SDK defines is listed, so
 * adding one fails the type check until it is given an owner:
 * - "stores": data, applied by the stores in lib/stores through `dispatch`;
 * - "ui": a side effect only (a sound, a toast, a prompt), answered by a bridge
 *   or component subscribing itself;
 * - "client": sent by the client, never received.
 * An event the stores follow may have UI side effects too; those subscribe
 * on their own and never fetch what a store holds.
 */
export type SocketEventOwner = "stores" | "ui" | "client";

export const SOCKET_EVENT_OWNERS: Record<SocketEventValue, SocketEventOwner> = {
  [SocketEventType.SESSION_REVOKED]: "ui",
  [SocketEventType.INSTANCE_SETTINGS_CHANGED]: "stores",
  [SocketEventType.TYPING_START]: "client",
  [SocketEventType.TYPING_STOP]: "client",
  [SocketEventType.CLIENT_ACTIVE]: "client",

  [SocketEventType.USER_STATUS]: "stores",
  [SocketEventType.USER_UPDATE]: "stores",
  [SocketEventType.USER_PROFILE_UPDATED]: "stores",
  [SocketEventType.USER_BADGES_CHANGED]: "stores",
  [SocketEventType.BADGE_UPDATED]: "stores",
  [SocketEventType.BADGE_AWARDED]: "ui",
  [SocketEventType.SOUNDBOARD_UPDATED]: "stores",
  [SocketEventType.CALENDAR_UPDATED]: "stores",
  [SocketEventType.CALENDAR_REMINDER]: "ui",
  [SocketEventType.CALENDAR_REMINDERS_UPDATED]: "ui",
  [SocketEventType.CALENDAR_READ_UPDATED]: "stores",
  [SocketEventType.CALENDAR_INVITATIONS_UPDATED]: "stores",
  [SocketEventType.PEER_SETTING_UPDATED]: "stores",
  [SocketEventType.NOTIFICATION_SETTING_UPDATED]: "ui",

  [SocketEventType.SERVER_ROLES_UPDATED]: "stores",
  [SocketEventType.SERVER_MEMBER_ROLES_UPDATED]: "stores",
  [SocketEventType.USER_PERMISSIONS_CHANGED]: "stores",

  [SocketEventType.FRIEND_REQUEST]: "stores",
  [SocketEventType.FEDERATION_DELIVERY_UPDATED]: "stores",
  [SocketEventType.FEDERATION_QUEUED_MESSAGE_UPDATED]: "stores",
  [SocketEventType.FRIEND_ACCEPT]: "stores",
  [SocketEventType.FRIEND_REMOVE]: "stores",
  [SocketEventType.USER_BLOCK_CHANGED]: "stores",

  [SocketEventType.SERVER_JOINED]: "stores",
  [SocketEventType.SERVER_UPDATED]: "stores",
  [SocketEventType.SERVER_DELETED]: "stores",
  [SocketEventType.SERVER_CHANNELS_UPDATED]: "stores",
  [SocketEventType.SERVER_MEMBER_JOINED]: "stores",
  [SocketEventType.SERVER_MEMBER_LEFT]: "stores",
  [SocketEventType.SERVER_MEMBER_UPDATED]: "stores",
  [SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED]: "stores",
  [SocketEventType.MODERATION_NOTICE]: "ui",

  [SocketEventType.CHANNEL_MEMBER_LEFT]: "stores",
  [SocketEventType.CHANNEL_PRIVATE_CREATED]: "stores",
  [SocketEventType.CHANNEL_PRIVATE_VISIBILITY_CHANGED]: "stores",
  [SocketEventType.CHANNEL_CREATED]: "stores",
  [SocketEventType.CHANNEL_TYPING]: "stores",
  [SocketEventType.CHANNEL_MESSAGE_ADDED]: "stores",
  [SocketEventType.CHANNEL_MESSAGE_UPDATED]: "stores",
  [SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED]: "stores",
  [SocketEventType.CHANNEL_MESSAGE_DELETED]: "stores",
  [SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED]: "stores",
  [SocketEventType.CHANNEL_MESSAGE_PINNED]: "stores",
  [SocketEventType.CHANNEL_MESSAGE_UNPINNED]: "stores",
  [SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED]: "stores",
  [SocketEventType.CHANNEL_MESSAGE_REACTION_REMOVED]: "stores",
  [SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED]: "stores",
  [SocketEventType.CHANNEL_READ_STATE_UPDATED]: "stores",
  [SocketEventType.CHANNEL_BUZZ]: "ui",

  [SocketEventType.CHANNEL_ROOM_STARTED]: "stores",
  [SocketEventType.CHANNEL_ROOM_FINISHED]: "stores",
  [SocketEventType.CHANNEL_PARTICIPANT_JOINED]: "stores",
  [SocketEventType.CHANNEL_PARTICIPANT_LEFT]: "stores",
  [SocketEventType.CHANNEL_LIVE_UPDATED]: "stores",
  [SocketEventType.CHANNEL_CALL_RINGING]: "ui",
  [SocketEventType.VOICE_MOVE_REQUESTED]: "stores",
  [SocketEventType.VOICE_ACCESS_REVOKED]: "stores",
  [SocketEventType.VOICE_DISCONNECTED]: "ui",
  [SocketEventType.CHANNEL_CALL_CANCELLED]: "ui",

  [SocketEventType.CHANNEL_USER_AUDIO_START]: "stores",
  [SocketEventType.CHANNEL_USER_AUDIO_STOP]: "stores",
  [SocketEventType.CHANNEL_USER_WEBCAM_START]: "stores",
  [SocketEventType.CHANNEL_USER_WEBCAM_STOP]: "stores",
  [SocketEventType.CHANNEL_USER_SCREEN_START]: "stores",
  [SocketEventType.CHANNEL_USER_SCREEN_STOP]: "stores",

  [SocketEventType.ACTIVITY_SESSION_UPDATED]: "ui",
  [SocketEventType.ACTIVITY_SEND]: "client",
  [SocketEventType.ACTIVITY_MESSAGE]: "ui",
};

type Handler = (payload: any) => void;

/**
 * Every store's handlers for one session, by event, in the order the stores
 * are listed (lib/stores/index.ts): one entry per event however many stores
 * follow it.
 */
export function storeRoutes(stores: readonly DataStore[], session: StoreSession): Map<string, Handler[]> {
  const routes = new Map<string, Handler[]>();
  stores.forEach((store) => {
    Object.entries(store.events(session)).forEach(([event, handle]) => {
      if (!handle) return;
      routes.set(event, [...(routes.get(event) ?? []), handle]);
    });
  });
  return routes;
}

/**
 * Apply one event to every store that follows it, telling readers once after
 * all of them have changed. A store's handler applies what the event carries
 * and, where it must read something again, invalidates it with
 * lib/stores/fetchScheduler rather than fetching, so events that touch the
 * same data in a burst cost one request.
 */
export function dispatch(handlers: readonly Handler[], payload: unknown): void {
  batchStores(() => {
    handlers.forEach((handle) => {
      try {
        handle(payload);
      } catch (error) {
        // one store failing to apply an event does not keep it from the others
        console.error("a store failed to apply a socket event:", error);
      }
    });
  });
}
