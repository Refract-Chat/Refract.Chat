import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import type * as Notifications from "expo-notifications";
import { toApiErrorResponse } from "@refract-chat/sdk";

import {
  beginPushSession,
  configurePushCategories,
  endPushSession,
  getPushNotifications,
  isCurrentPushSession,
  pushPermissionGranted,
  removePushRegistration,
  savePushRegistration,
} from "../lib/pushNotifications";
import { storage } from "../lib/storage";
import { useSession } from "./SessionContext";

export type PushStatus = "idle" | "registering" | "registered" | "denied" | "unavailable" | "error";
interface PushValue {
  status: PushStatus;
  error: string | null;
  /** Ask for permission if need be, and register this phone again. */
  retry: () => void;
  /** This installation's id, to pick this phone out of the account's device list. */
  deviceId: string | null;
}

const PushNotificationsContext = createContext<PushValue | null>(null);

async function getNativeToken(notifications: typeof Notifications): Promise<Notifications.DevicePushToken> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      notifications.getDevicePushTokenAsync(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Couldn't obtain a push token. Check your connection and try again.")),
          15000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function PushNotificationsProvider({ children }: { children: React.ReactNode }) {
  const { status: sessionStatus, instanceUrl, token: sessionToken, user } = useSession();
  const userId = user?.id;
  const [status, setStatus] = useState<PushStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const retryRef = useRef<() => void>(() => undefined);
  const retry = useCallback(() => retryRef.current(), []);

  useEffect(() => {
    void storage
      .readPushDeviceId()
      .then(setDeviceId)
      .catch(() => undefined);
  }, [status]);

  useEffect(() => {
    setError(null);
    if (sessionStatus !== "signedIn" || !instanceUrl || !sessionToken || !userId) {
      setStatus("idle");
      return;
    }
    const session = { instanceUrl, token: sessionToken, userId };
    const generation = beginPushSession(session);
    let cancelled = false;
    let running = false;
    let queuedToken: Notifications.DevicePushToken | undefined;
    let tokenListener: { remove: () => void } | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    const current = () => !cancelled && isCurrentPushSession(generation);
    let configurationReady = false;
    // Android reports never-asked as "denied" (canAskAgain still true), not "undetermined", so prompt once per sign-in.
    let autoPrompted = false;
    const configure = async () => {
      const notifications = await getPushNotifications();
      if (notifications && !configurationReady) {
        await configurePushCategories(notifications);
        configurationReady = true;
      }
      return notifications;
    };

    const register = async (requestPermission = false, changedToken?: Notifications.DevicePushToken) => {
      if (!current()) return;
      if (running) {
        if (changedToken) queuedToken = changedToken;
        return;
      }
      clearTimeout(retryTimer);
      running = true;
      setStatus("registering");
      setError(null);
      try {
        const notifications = await configure();
        if (!current()) return;
        if (!notifications) {
          setStatus("unavailable");
          return;
        }
        let permission = await notifications.getPermissionsAsync();
        if (
          !pushPermissionGranted(permission) &&
          permission.canAskAgain &&
          (requestPermission || permission.status === "undetermined" || (Platform.OS === "android" && !autoPrompted))
        ) {
          autoPrompted = true;
          permission = await notifications.requestPermissionsAsync({
            ios: { allowAlert: true, allowBadge: true, allowSound: true },
          });
        }
        if (!current()) return;
        if (!pushPermissionGranted(permission)) {
          await removePushRegistration(session, generation);
          if (current()) setStatus("denied");
          return;
        }
        const nativeToken = changedToken ?? (await getNativeToken(notifications));
        if (!current()) return;
        const registration = await savePushRegistration(generation, session, nativeToken);
        if (!current() || !registration) return;
        setStatus("registered");
        retries = 0;
      } catch (failure) {
        if (!current()) return;
        setStatus("error");
        setError(
          failure instanceof Error
            ? failure.message
            : (toApiErrorResponse(failure).message ?? "Couldn't register notifications. Try again."),
        );
        // Retry transient token/API failures; foregrounding and the settings button also retry.
        if (retries < 3 && AppState.currentState === "active") {
          retryTimer = setTimeout(() => void register(), 10000 * 2 ** retries++);
        }
      } finally {
        running = false;
        if (queuedToken && current()) {
          const latest = queuedToken;
          queuedToken = undefined;
          void register(false, latest);
        }
      }
    };

    retryRef.current = () => {
      retries = 0;
      void register(true);
    };
    void getPushNotifications()
      .then((notifications) => {
        if (!notifications || !current()) return;
        tokenListener = notifications.addPushTokenListener((nativeToken) => void register(false, nativeToken));
      })
      .catch(() => undefined);
    void register();

    const appStateListener = AppState.addEventListener("change", (state) => {
      if (state === "active") void register();
    });
    return () => {
      cancelled = true;
      endPushSession(generation);
      retryRef.current = () => undefined;
      clearTimeout(retryTimer);
      tokenListener?.remove();
      appStateListener.remove();
    };
  }, [sessionStatus, instanceUrl, sessionToken, userId]);

  const value = useMemo(() => ({ status, error, retry, deviceId }), [status, error, retry, deviceId]);
  return <PushNotificationsContext.Provider value={value}>{children}</PushNotificationsContext.Provider>;
}

export function usePushNotifications(): PushValue {
  const context = useContext(PushNotificationsContext);
  if (!context) throw new Error("usePushNotifications requires PushNotificationsProvider");
  return context;
}
