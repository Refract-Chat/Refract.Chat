import {
  PUSH_DELIVERY_FIELDS,
  PUSH_PAYLOAD_TYPES,
  PushCategory,
  PushChannel,
  PushSound,
  decryptPushPayload,
  type IPushPayload,
  type PushPayloadType,
} from "@refract-chat/sdk";

/** Where a shown notification leads: the routing fields it keeps as its data. */
export interface PushTarget {
  type: PushPayloadType;
  instanceUrl: string;
  userId: number;
  /** Absent on a test notification, and on one about an event, which leads to the event instead. */
  channelId?: number;
  serverId: number | null;
  messageId?: number;
  /** The calendar event an invitation or reminder is about. */
  eventId?: number;
  /** The invitation its answer buttons respond to. */
  invitationId?: number;
  /** The reminder its snooze and dismiss buttons act on. */
  reminderId?: number;
  /** When the instance sent it, epoch ms; absent on notifications from before it was recorded. */
  sentAt?: number;
  /** Original call timestamp when a late ring is presented as a missed-call message. */
  callStartedAt?: number;
}

const TYPES: readonly PushPayloadType[] = PUSH_PAYLOAD_TYPES;

/** A push about a calendar event rather than a conversation. */
export function isEventPush(type: PushPayloadType): type is "event_invitation" | "event_reminder" {
  return type === "event_invitation" || type === "event_reminder";
}

function positiveId(value: unknown): number | null {
  const id = typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? Number(value) : value;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function pushInstanceUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      return null;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** Accept numeric strings, and never follow arbitrary URLs from a notification. */
export function parsePushTarget(data: unknown): PushTarget | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const {
    type,
    instanceUrl,
    userId,
    channelId,
    serverId,
    messageId,
    sentAt,
    callStartedAt,
    eventId,
    invitationId,
    reminderId,
  } = data as Record<string, unknown>;
  if (!TYPES.includes(type as PushPayloadType)) return null;
  const instance = pushInstanceUrl(instanceUrl);
  const user = positiveId(userId);
  const channel = channelId === undefined ? undefined : positiveId(channelId);
  const server = serverId == null ? null : positiveId(serverId);
  const message = messageId === undefined ? undefined : positiveId(messageId);
  if (!instance || !user || channel === null || (serverId != null && !server) || message === null) return null;
  // an invitation or reminder leads to its event in its server, and each button needs the thing it acts on
  const aboutEvent = isEventPush(type as PushPayloadType);
  const event = eventId === undefined ? undefined : positiveId(eventId);
  const invitation = invitationId === undefined ? undefined : positiveId(invitationId);
  const reminder = reminderId === undefined ? undefined : positiveId(reminderId);
  if (aboutEvent ? !server || !event : type !== "test" && channel === undefined) return null;
  if ((type === "event_invitation" && !invitation) || (type === "event_reminder" && !reminder)) return null;
  return {
    type: type as PushPayloadType,
    instanceUrl: instance,
    userId: user,
    ...(channel === undefined ? {} : { channelId: channel }),
    serverId: server,
    ...(message === undefined ? {} : { messageId: message }),
    ...(aboutEvent && event ? { eventId: event } : {}),
    ...(type === "event_invitation" && invitation ? { invitationId: invitation } : {}),
    ...(type === "event_reminder" && reminder ? { reminderId: reminder } : {}),
    ...(typeof sentAt === "number" && Number.isFinite(sentAt) ? { sentAt } : {}),
    ...(typeof callStartedAt === "number" && Number.isFinite(callStartedAt) ? { callStartedAt } : {}),
  };
}

export function pushTargetMatchesSession(target: PushTarget, instanceUrl: string, userId: number): boolean {
  return target.instanceUrl === pushInstanceUrl(instanceUrl) && target.userId === userId;
}

/** Android replaces this conversation's card, keeping messages and mentions in the same history. */
export function pushMessageIdentifier(target: PushTarget): string | undefined {
  if (
    (target.type !== "message" && target.type !== "mention") ||
    !target.channelId ||
    !target.messageId ||
    target.callStartedAt !== undefined
  )
    return undefined;
  return `refract.message.${encodeURIComponent(target.instanceUrl)}.${target.userId}.${target.channelId}`;
}

/**
 * Android keeps one notification per invitation and per reminder: a reminder
 * that comes again after being snoozed replaces the one it was snoozed from.
 */
export function pushEventIdentifier(target: PushTarget): string | undefined {
  const id = target.type === "event_invitation" ? target.invitationId : target.reminderId;
  if (!isEventPush(target.type) || !id) return undefined;
  return `refract.${target.type}.${encodeURIComponent(target.instanceUrl)}.${target.userId}.${id}`;
}

/**
 * When an event starts, as this phone writes dates. The instance cannot know
 * the phone's timezone or language, so it sends the moment and the phone
 * words it. An all-day event is a calendar date wherever it is read.
 */
export function pushEventTime(payload: Pick<IPushPayload, "startsAt" | "allDay">): string | null {
  if (!payload.startsAt) return null;
  if (payload.allDay) {
    const [year, month, day] = payload.startsAt.slice(0, 10).split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return Number.isFinite(date.getTime())
      ? `${date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}, all day`
      : null;
  }
  const start = new Date(payload.startsAt);
  return Number.isFinite(start.getTime())
    ? start.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
    : null;
}

/** A rolled-up card reuses its identifier; actions still belong to an individual delivered message. */
export function pushEventKey(identifier: string, data: unknown): string {
  const target = parsePushTarget(data);
  return JSON.stringify([identifier, target]);
}

/** Bound duplicate-event tracking for a long-running background runtime. */
export function markPushEventHandled(handled: Set<string>, key: string): boolean {
  if (handled.has(key)) return false;
  handled.add(key);
  if (handled.size > 128) handled.delete(handled.values().next().value!);
  return true;
}

/** Android dismisses atomically against its message event; other platforms use distinct delivered IDs. */
export async function dismissPresentedPushEvent(
  notifications: Pick<
    typeof import("expo-notifications"),
    "getPresentedNotificationsAsync" | "dismissNotificationAsync"
  >,
  identifier: string,
  data: unknown,
  dismissNativeEvent?: (identifier: string, data: unknown) => boolean,
): Promise<void> {
  if (dismissNativeEvent?.(identifier, data)) return;
  const shown = await notifications.getPresentedNotificationsAsync();
  const current = shown.find((notification) => notification.request.identifier === identifier);
  if (current && pushEventKey(identifier, current.request.content.data) === pushEventKey(identifier, data))
    await notifications.dismissNotificationAsync(identifier);
}

/**
 * How long a call push may take to arrive and still ring. Later than this the
 * call has almost certainly ended, so it shows as missed. Mirrored in the iOS
 * notification service extension.
 */
export const CALL_RING_SECONDS = 60;

/** What the phone shows for a push it has opened. */
export interface PushPresentation {
  title: string;
  body: string;
  data: PushTarget & Pick<IPushPayload, "sender" | "conversationTitle" | "preview">;
  /** Only message pushes roll up; calls and local error notifications retain independent identities. */
  identifier?: string;
  categoryIdentifier?: string;
  sound: string;
  /** The Android channel, which also decides the sound there. */
  channelId: string;
}

/** The ciphertext of an encrypted push, as FCM delivers it to the app. Null for anything else. */
export function encryptedPayloadOf(data: unknown): string | null {
  const value =
    data && typeof data === "object" ? (data as Record<string, unknown>)[PUSH_DELIVERY_FIELDS.payload] : null;
  return typeof value === "string" ? value : null;
}

/**
 * Open a push with this sign-in's secret and check it is for the account and
 * instance signed in here. Null when it is not, or cannot be opened: a push
 * for an earlier sign-in, or one that was altered on the way.
 */
export function openPush(
  key: string,
  ciphertext: string,
  session: { instanceUrl: string; userId: number },
): IPushPayload | null {
  const payload = decryptPushPayload(key, ciphertext);
  if (!payload) return null;
  const target = parsePushTarget(payload);
  return target && pushTargetMatchesSession(target, session.instanceUrl, session.userId) ? payload : null;
}

/** Title, text, buttons and sound for an opened push, as the notification it becomes. */
export function presentPush(payload: IPushPayload, now = Date.now()): PushPresentation {
  const route = parsePushTarget(payload)!;
  const quiet = { sound: PushSound.MESSAGE, channelId: PushChannel.MESSAGES };
  const messageData = {
    ...route,
    ...(payload.preview ? { preview: payload.preview } : {}),
    ...(payload.preview !== "none" && payload.sender ? { sender: payload.sender } : {}),
    ...(payload.preview !== "none" && payload.conversationTitle
      ? { conversationTitle: payload.conversationTitle }
      : {}),
  };
  switch (payload.type) {
    case "incoming_call":
      // a ring that arrives after the call is over would only mislead: show it as missed, leading to the chat
      if (now - payload.sentAt > CALL_RING_SECONDS * 1000)
        return {
          title: payload.title,
          body: "Missed call",
          data: { ...route, type: "message", callStartedAt: payload.sentAt },
          categoryIdentifier: PushCategory.MESSAGE,
          ...quiet,
        };
      return {
        title: payload.title,
        body: payload.body,
        data: route,
        categoryIdentifier: PushCategory.INCOMING_CALL,
        sound: PushSound.INCOMING_CALL,
        channelId: PushChannel.CALLS,
      };
    case "mention":
      return {
        title: payload.title,
        body: payload.body,
        data: messageData,
        identifier: pushMessageIdentifier(route),
        categoryIdentifier: PushCategory.MENTION,
        sound: PushSound.MENTION,
        channelId: PushChannel.MENTIONS,
      };
    case "message":
      return {
        title: payload.title,
        body: payload.body,
        data: messageData,
        identifier: pushMessageIdentifier(route),
        categoryIdentifier: PushCategory.MESSAGE,
        ...quiet,
      };
    case "event_invitation": {
      const time = pushEventTime(payload);
      return {
        title: payload.title,
        body: time ? `${payload.body} · ${time}` : payload.body,
        data: route,
        identifier: pushEventIdentifier(route),
        categoryIdentifier: PushCategory.EVENT_INVITATION,
        sound: PushSound.EVENT,
        channelId: PushChannel.EVENTS,
      };
    }
    case "event_reminder":
      return {
        title: payload.title,
        body: payload.body,
        data: route,
        identifier: pushEventIdentifier(route),
        // within five minutes of the start there is nothing left to snooze to
        categoryIdentifier: payload.canSnooze ? PushCategory.EVENT_REMINDER : PushCategory.EVENT_REMINDER_FINAL,
        sound: PushSound.EVENT,
        channelId: PushChannel.EVENTS,
      };
    default:
      return { title: payload.title, body: payload.body, data: route, ...quiet };
  }
}
