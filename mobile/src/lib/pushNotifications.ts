import { AppState, Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as Device from "expo-device";
import type * as Notifications from "expo-notifications";
import { ApiService, ClientKind, type IPushDeviceRegistration } from "@refract-chat/sdk";

import { applicationId } from "./applicationId";
import { apiBaseUrl } from "./instance";
import { configurePushCategories as configureNativePushCategories } from "./pushCategories";
import {
  encryptedPayloadOf,
  isEventPush,
  parsePushTarget,
  pushTargetMatchesSession,
  type PushTarget,
} from "./pushTarget";
import { storage } from "./storage";
import { clearMessageNotifications } from "../../modules/message-notifications";

type NotificationModule = typeof Notifications;
export interface PushSession {
  instanceUrl: string;
  token: string;
  userId: number;
}

let notificationsPromise: Promise<NotificationModule | null> | null = null;
let sessionGeneration = 0;
let activeSession: PushSession | null = null;
let pushSuppressed = false;
const foregroundMessageNotices = new Map<number, number>();
const FOREGROUND_NOTICE_TTL_MS = 60_000;

/** Record an alert actually emitted by the socket, scoped to this account's push session. */
export function markForegroundMessageNotice(
  messageId: number,
  session: Pick<PushSession, "instanceUrl" | "userId">,
): void {
  if (!activeSession || activeSession.instanceUrl !== session.instanceUrl || activeSession.userId !== session.userId)
    return;
  foregroundMessageNotices.delete(messageId);
  foregroundMessageNotices.set(messageId, Date.now());
  if (foregroundMessageNotices.size > 128)
    foregroundMessageNotices.delete(foregroundMessageNotices.keys().next().value!);
}

// invitations and reminders the open app has already told of, so their push does not tell again
const foregroundEventNotices = new Map<string, number>();

/** Record that the open app has alerted to an invitation or reminder, for this account's push session. */
export function markForegroundEventNotice(
  type: "event_invitation" | "event_reminder",
  id: number,
  session: Pick<PushSession, "instanceUrl" | "userId">,
): void {
  if (!activeSession || activeSession.instanceUrl !== session.instanceUrl || activeSession.userId !== session.userId)
    return;
  const key = `${type}:${id}`;
  foregroundEventNotices.delete(key);
  foregroundEventNotices.set(key, Date.now());
  if (foregroundEventNotices.size > 64) foregroundEventNotices.delete(foregroundEventNotices.keys().next().value!);
}

export function setPushSuppressed(suppressed: boolean): void {
  pushSuppressed = suppressed;
}

/** Socket alerts read this too, so a status event takes effect before React renders. */
export function areNotificationsSuppressed(): boolean {
  return pushSuppressed;
}
let mutations: Promise<unknown> = Promise.resolve();

/** Older development builds can keep running until their native modules are rebuilt. */
export function getPushNotifications(): Promise<NotificationModule | null> {
  if (
    (Platform.OS !== "android" && Platform.OS !== "ios") ||
    !Device.isDevice ||
    Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
    !requireOptionalNativeModule("ExpoPushTokenManager")
  )
    return Promise.resolve(null);
  notificationsPromise ??= import("expo-notifications")
    .then((notifications) => {
      notifications.setNotificationHandler({
        handleNotification: async (notification) => {
          // the encrypted push itself is never shown: the background task opens it and shows what it says
          if (encryptedPayloadOf(notification.request.content.data))
            return { shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false };
          const target = parsePushTarget(notification.request.content.data);
          const show =
            !pushSuppressed &&
            !!activeSession &&
            !!target &&
            pushTargetMatchesSession(target, activeSession.instanceUrl, activeSession.userId);
          // A connection alone doesn't prove a message was received: an in-flight
          // push after reconnect still needs its banner unless this exact event alerted.
          const alertedAt = target?.messageId ? foregroundMessageNotices.get(target.messageId) : undefined;
          const inAppMessage =
            AppState.currentState === "active" &&
            alertedAt !== undefined &&
            Date.now() - alertedAt < FOREGROUND_NOTICE_TTL_MS &&
            (target?.type === "message" || target?.type === "mention");
          // likewise an invitation or reminder the open app has just told of itself
          const toldAt =
            target && isEventPush(target.type)
              ? foregroundEventNotices.get(`${target.type}:${target.invitationId ?? target.reminderId}`)
              : undefined;
          const inAppEvent =
            AppState.currentState === "active" &&
            toldAt !== undefined &&
            Date.now() - toldAt < FOREGROUND_NOTICE_TTL_MS;
          const alert = show && !inAppMessage && !inAppEvent;
          return {
            shouldShowBanner: alert,
            shouldShowList: show,
            shouldPlaySound: alert,
            shouldSetBadge: false,
          };
        },
      });
      return notifications;
    })
    .catch((error) => {
      notificationsPromise = null;
      throw error;
    });
  return notificationsPromise;
}

// Install the presentation handler before a signed-in notification can arrive.
void getPushNotifications().catch(() => undefined);

export function beginPushSession(session: PushSession): number {
  activeSession = session;
  foregroundMessageNotices.clear();
  foregroundEventNotices.clear();
  return ++sessionGeneration;
}

export function isCurrentPushSession(generation: number): boolean {
  return generation === sessionGeneration && activeSession !== null;
}

export function endPushSession(generation?: number): void {
  if (generation !== undefined && generation !== sessionGeneration) return;
  activeSession = null;
  foregroundMessageNotices.clear();
  foregroundEventNotices.clear();
  sessionGeneration++;
  clearMessageNotifications();
}

function sessionApi(session: Pick<PushSession, "instanceUrl" | "token">): ApiService {
  // Capture credentials and URL: an in-flight registration must not switch accounts.
  const client = new ApiService();
  client.setBaseURL(apiBaseUrl(session.instanceUrl));
  client.setToken(session.token);
  client.setClientKind(ClientKind.MOBILE);
  return client;
}

function serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutations.then(operation);
  mutations = result.catch(() => undefined);
  return result;
}

export async function savePushRegistration(
  generation: number,
  session: PushSession,
  nativeToken: Notifications.DevicePushToken,
): Promise<IPushDeviceRegistration | null> {
  if ((nativeToken.type !== "android" && nativeToken.type !== "ios") || typeof nativeToken.data !== "string") {
    throw new Error("The device did not return a native push token.");
  }
  if (!applicationId) throw new Error("Rebuild the app with its package or bundle identifier.");
  const encryptionKey = await storage.getOrCreatePushKey();
  if (!encryptionKey) throw new Error("Rebuild the app: this build can't keep a notification key securely.");
  const registration: IPushDeviceRegistration = {
    deviceId: await storage.getPushDeviceId(),
    platform: nativeToken.type,
    token: nativeToken.data,
    applicationId,
    encryptionKey,
    name: (Device.deviceName || Device.modelName || "").slice(0, 64) || null,
    ...(nativeToken.type === "ios" ? { apnsEnvironment: await apnsEnvironment() } : {}),
  };
  return serializeMutation(async () => {
    if (!isCurrentPushSession(generation)) return null;
    await sessionApi(session).notifications.registerDevice(registration);
    return isCurrentPushSession(generation) ? registration : null;
  });
}

export async function removePushRegistration(
  session: Pick<PushSession, "instanceUrl" | "token">,
  generation?: number,
): Promise<void> {
  const deviceId = await storage.readPushDeviceId();
  if (!deviceId) return;
  await serializeMutation(async () => {
    if (generation !== undefined && !isCurrentPushSession(generation)) return;
    await sessionApi(session).notifications.unregisterDevice(deviceId);
  });
}

/** Which APNs environment this signed build's entitlement uses; a development build talks to the sandbox. */
async function apnsEnvironment(): Promise<"sandbox" | "production"> {
  try {
    const Application = await import("expo-application");
    return (await Application.getIosPushNotificationServiceEnvironmentAsync()) === "development"
      ? "sandbox"
      : "production";
  } catch {
    return "production";
  }
}

/** Wait for a registration already on its way, so signing out cannot race it. */
export function settlePushRegistrations(): Promise<void> {
  return serializeMutation(async () => undefined);
}

/** Clear notifications already shown that `matches` picks out, such as a conversation's once it is open. */
export async function dismissPushNotifications(matches: (target: PushTarget) => boolean): Promise<void> {
  const notifications = await getPushNotifications().catch(() => null);
  if (!notifications) return;
  const shown = await notifications.getPresentedNotificationsAsync();
  await Promise.all(
    shown
      .filter((notification) => {
        const target = parsePushTarget(notification.request.content.data);
        return !!target && matches(target);
      })
      .map((notification) => notifications.dismissNotificationAsync(notification.request.identifier)),
  );
}

export async function configurePushCategories(notifications: NotificationModule): Promise<void> {
  await configureNativePushCategories(notifications, Platform.OS);
}

export function pushPermissionGranted(permission: Notifications.NotificationPermissionsStatus): boolean {
  // iOS provisional permission allows delivery quietly to Notification Center.
  return permission.granted || permission.ios?.status === 3;
}
