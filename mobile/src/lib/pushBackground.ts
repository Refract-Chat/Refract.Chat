import { Platform } from "react-native";
import * as TaskManager from "expo-task-manager";
import type { NotificationResponse } from "expo-notifications";
import { ApiService, PushAction, PushChannel, type CalendarAttendanceStatus } from "@refract-chat/sdk";

import { apiBaseUrl } from "./instance";
import { getPushNotifications } from "./pushNotifications";
import {
  dismissPresentedPushEvent,
  encryptedPayloadOf,
  markPushEventHandled,
  openPush,
  parsePushTarget,
  presentPush,
  pushEventKey,
  pushTargetMatchesSession,
} from "./pushTarget";
import { newSendNonce } from "./sendNonce";
import { getSessionToken } from "./session";
import { storage } from "./storage";
import { recordIncomingCall } from "./callHistory";
import { dismissMessageNotificationEvent } from "../../modules/message-notifications";

/**
 * Push work that runs without the app on screen, possibly in a JavaScript
 * runtime started just for it. Imported first thing in index.ts, so the task
 * is defined before Android can hand it anything.
 *
 * - Android delivers every push as data only: the task opens it with this
 *   sign-in's secret and shows the notification itself. (On iOS the
 *   notification service extension does that before the system shows it.)
 * - Replying, declining a call, answering an event invitation and snoozing or
 *   dismissing an event reminder run here, on both platforms, without opening the app.
 */
const PUSH_TASK = "refract.push-background";

const handledResponses = new Set<string>();

/** The signed-in account, from storage: there may be no React tree to ask. */
async function storedSession() {
  const [instanceUrl, userId] = await Promise.all([storage.getInstanceUrl(), storage.getSessionUserId()]);
  return instanceUrl && userId ? { instanceUrl, userId } : null;
}

/** Open an encrypted push and show it. One that can't be opened for this sign-in is dropped. */
async function showEncryptedPush(data: unknown): Promise<void> {
  const ciphertext = encryptedPayloadOf(data);
  if (!ciphertext) return;
  const [session, key, notifications] = await Promise.all([
    storedSession(),
    storage.getPushKey(),
    getPushNotifications(),
  ]);
  if (!session || !key || !notifications) return;
  const payload = openPush(key, ciphertext, session);
  if (!payload) return;
  if (payload.type === "incoming_call" && payload.channelId)
    await recordIncomingCall(session, {
      channelId: payload.channelId,
      startedAt: payload.sentAt,
      callerName: payload.title,
      outcome: Date.now() - payload.sentAt > 60_000 ? "missed" : "ringing",
    }).catch(() => undefined);
  const shown = presentPush(payload);
  await notifications.scheduleNotificationAsync({
    ...(Platform.OS === "android" && shown.identifier ? { identifier: shown.identifier } : {}),
    content: {
      title: shown.title,
      body: shown.body,
      data: { ...shown.data },
      sound: shown.sound,
      ...(shown.categoryIdentifier ? { categoryIdentifier: shown.categoryIdentifier } : {}),
    },
    trigger: Platform.OS === "android" ? { channelId: shown.channelId } : null,
  });
}

/** A response handed to the background task arrives unmapped: its data may still be a JSON string. */
function responseData(response: NotificationResponse): unknown {
  const content = response.notification?.request?.content as
    (NotificationResponse["notification"]["request"]["content"] & { dataString?: string }) | undefined;
  if (content?.data && Object.keys(content.data).length) return content.data;
  try {
    return typeof content?.dataString === "string" ? JSON.parse(content.dataString) : null;
  } catch {
    return null;
  }
}

/** Send what was typed into a notification's reply box, as the signed-in account. */
async function sendReply(response: NotificationResponse): Promise<void> {
  const notifications = await getPushNotifications();
  if (!notifications) return;
  const identifier = response.notification.request.identifier;
  const text = response.userText?.trim() ?? "";
  const target = parsePushTarget(responseData(response));
  try {
    const session = await storedSession();
    if (
      !text ||
      !target?.channelId ||
      !session ||
      !pushTargetMatchesSession(target, session.instanceUrl, session.userId)
    )
      throw new Error("This notification isn't for the account signed in here.");
    const client = new ApiService();
    client.setBaseURL(apiBaseUrl(session.instanceUrl));
    client.setToken(await getSessionToken(session.instanceUrl));
    await client.message.sendMessage({
      channelId: target.channelId,
      content: text,
      // in a server channel the reply hangs off what mentioned you; a direct message just carries on
      ...(target.serverId && target.messageId ? { replyToMessageId: target.messageId } : {}),
      // A reply to a conversation on an instance that can't be reached just now is held by ours and
      // sent when it can be, rather than failing here: it is waiting in the conversation when opened
      nonce: newSendNonce(),
      queueIfUnreachable: true,
    });
    await dismissPresentedPushEvent(notifications, identifier, responseData(response), dismissMessageNotificationEvent);
  } catch {
    await dismissPresentedPushEvent(
      notifications,
      identifier,
      responseData(response),
      dismissMessageNotificationEvent,
    ).catch(() => undefined);
    await notifications.scheduleNotificationAsync({
      content: {
        title: "Couldn't send your reply",
        body: text ? `“${text}” wasn't sent. Open Refract to try again.` : "Open Refract to try again.",
        data: target ? { ...target, type: "message" } : {},
      },
      trigger: Platform.OS === "android" ? { channelId: PushChannel.MESSAGES } : null,
    });
  }
}

/** The answer each invitation button gives. */
const EVENT_ANSWERS: Record<string, Exclude<CalendarAttendanceStatus, "pending">> = {
  [PushAction.EVENT_ACCEPT]: "accepted",
  [PushAction.EVENT_TENTATIVE]: "tentative",
  [PushAction.EVENT_DECLINE]: "declined",
};
const EVENT_ACTIONS: string[] = [
  ...Object.keys(EVENT_ANSWERS),
  PushAction.REMINDER_SNOOZE,
  PushAction.REMINDER_DISMISS,
];

/**
 * Answer an invitation, or snooze or dismiss a reminder, as the signed-in
 * account. If it can't be done the notification is replaced by one saying so,
 * which still leads to the event.
 */
async function actOnEvent(response: NotificationResponse): Promise<void> {
  const notifications = await getPushNotifications();
  if (!notifications) return;
  const { actionIdentifier } = response;
  const identifier = response.notification.request.identifier;
  const target = parsePushTarget(responseData(response));
  const answer = EVENT_ANSWERS[actionIdentifier];
  try {
    const session = await storedSession();
    if (!target || !session || !pushTargetMatchesSession(target, session.instanceUrl, session.userId))
      throw new Error("This notification isn't for the account signed in here.");
    const client = new ApiService();
    client.setBaseURL(apiBaseUrl(session.instanceUrl));
    client.setToken(await getSessionToken(session.instanceUrl));
    if (answer && target.invitationId) await client.calendar.respondToInvitation(target.invitationId, answer);
    else if (actionIdentifier === PushAction.REMINDER_SNOOZE && target.reminderId)
      await client.calendar.snoozeReminder(target.reminderId);
    else if (actionIdentifier === PushAction.REMINDER_DISMISS && target.reminderId)
      await client.calendar.dismissReminder(target.reminderId);
    else throw new Error("This notification has nothing to act on.");
    await notifications.dismissNotificationAsync(identifier);
  } catch {
    await notifications.dismissNotificationAsync(identifier).catch(() => undefined);
    await notifications.scheduleNotificationAsync({
      content: {
        title: answer ? "Couldn't save your answer" : "Couldn't update the reminder",
        body: answer ? "Open Refract to answer the invitation." : "Open Refract to see the event.",
        data: target ? { ...target } : {},
      },
      trigger: Platform.OS === "android" ? { channelId: PushChannel.EVENTS } : null,
    });
  }
}

async function handleResponse(response: NotificationResponse): Promise<void> {
  const { actionIdentifier } = response;
  const forEvent = EVENT_ACTIONS.includes(actionIdentifier);
  if (actionIdentifier !== PushAction.REPLY && actionIdentifier !== PushAction.DECLINE && !forEvent) return;
  // a live Android app hears a response twice, through its listener and the task
  const key = JSON.stringify([
    pushEventKey(response.notification.request.identifier, responseData(response)),
    actionIdentifier,
    response.userText ?? null,
  ]);
  if (!markPushEventHandled(handledResponses, key)) return;
  if (forEvent) await actOnEvent(response);
  else if (actionIdentifier === PushAction.REPLY) await sendReply(response);
  else {
    const session = await storedSession();
    const target = parsePushTarget(responseData(response));
    if (
      session &&
      target?.type === "incoming_call" &&
      target.channelId &&
      pushTargetMatchesSession(target, session.instanceUrl, session.userId)
    )
      await recordIncomingCall(session, {
        channelId: target.channelId,
        startedAt: target.sentAt ?? Date.now(),
        callerName: response.notification.request.content.title ?? "Incoming call",
        outcome: "declined",
      }).catch(() => undefined);
    await (await getPushNotifications())?.dismissNotificationAsync(response.notification.request.identifier);
  }
}

/**
 * The FCM data fields of a message handed to the task: under `data` when it
 * runs straight away, or under `notification.data` when Android ran it as a
 * scheduled job.
 */
function remoteData(task: Record<string, unknown> | undefined): unknown {
  const message = (task?.notification && typeof task.notification === "object" ? task.notification : task) as
    Record<string, unknown> | undefined;
  return message?.data ?? message;
}

TaskManager.defineTask<Record<string, unknown>>(PUSH_TASK, async ({ data }) => {
  try {
    if (data && "actionIdentifier" in data) await handleResponse(data as unknown as NotificationResponse);
    else await showEncryptedPush(remoteData(data));
  } catch {
    // a background task has nobody to tell; the push simply isn't shown
  }
});

// Install both before the first notification can arrive. A build without the
// native modules (Expo Go, an old development client) has nothing to install.
void getPushNotifications()
  .then(async (notifications) => {
    if (!notifications) return;
    notifications.addNotificationResponseReceivedListener((response) => void handleResponse(response).catch(() => {}));
    await notifications.registerTaskAsync(PUSH_TASK);
  })
  .catch(() => undefined);
