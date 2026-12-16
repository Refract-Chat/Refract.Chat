import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  api,
  toApiErrorResponse,
  type IInstanceDetails,
  type IInterstitialReason,
  type IUserOwn,
} from "@refract-chat/sdk";

import { clearAttachmentFiles } from "../lib/attachments";
import { jsonCache } from "../lib/diskCache";
import { clearSharedFiles, incomingShares } from "../lib/incomingShare";
import { apiBaseUrl, instanceHost } from "../lib/instance";
import { storage } from "../lib/storage";
import {
  dismissPushNotifications,
  endPushSession,
  settlePushRegistrations,
  setPushSuppressed,
} from "../lib/pushNotifications";
import { flushPendingLogouts, getSessionToken, queueLogout, SessionEnded } from "../lib/session";

/**
 * - booting: reading what was saved on the device
 * - needsInstance: no instance chosen yet
 * - signedOut: an instance is chosen, nobody is signed in
 * - signedIn: a session is restored or freshly made
 * - unreachable: a saved session exists but the instance did not answer
 */
export type SessionStatus = "booting" | "needsInstance" | "signedOut" | "signedIn" | "unreachable";

export interface LoginResult {
  error?: string;
  // the account exists but cannot sign in yet; not an error the person made
  notice?: string;
}

interface SessionValue {
  status: SessionStatus;
  instanceUrl: string | null;
  instance: IInstanceDetails | null;
  token: string | null;
  user: IUserOwn | null;
  bootError: string | null;

  /** checks the address answers as a Refract instance, then makes it the current one */
  selectInstance: (url: string) => Promise<string | null>;
  login: (email: string, password: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  retry: () => Promise<void>;
  /**
   * A session token the instance accepts, or null while there is none to be had. Pass the token
   * it has just turned down (`refused`) to have that one replaced whatever its expiry reads.
   * Signs out only when the instance refuses the sign-in itself.
   */
  renewSession: (refused?: string | null) => Promise<string | null>;
  refreshUser: () => Promise<void>;
  refreshInstance: () => Promise<void>;
  /** fold in what changed about your own account: a save's answer, or a socket event */
  updateUser: (patch: Partial<IUserOwn>) => void;
}

const SessionContext = createContext<SessionValue | null>(null);

// the session itself was refused, rather than the instance being unreachable
const SESSION_REJECTED_CODES = new Set(["unauthorized", "invalid_token", "invalid_token_type", "account_denied"]);

const INTERSTITIAL_NOTICES: Record<IInterstitialReason, string> = {
  "pending-email-verification": "Check your email for a verification link, then sign in again.",
  "pending-approval": "Your account is waiting for an instance admin to approve it.",
};

// The token `api` carries right now. It is set before the provider's `token`, which tells the app
// a session is ready, and a renewal in between has to know which one was sent.
let liveToken: string | null = null;
const setLiveToken = (next: string | null) => {
  liveToken = next;
  api.setToken(next);
};

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>("booting");
  const [instanceUrl, setInstanceUrl] = useState<string | null>(null);
  const [instance, setInstance] = useState<IInstanceDetails | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<IUserOwn | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  const instanceUrlRef = useRef(instanceUrl);
  instanceUrlRef.current = instanceUrl;
  const instanceRevision = useRef(0);
  // moved on by every sign-in and sign-out, so a start still checking its session can't revive one that ended
  const sessionRevision = useRef(0);
  // moved on by every change to your own account, so a fetched copy doesn't undo one made meanwhile
  const userRevision = useRef(0);
  const refreshInstance = useCallback(async () => {
    const url = instanceUrlRef.current;
    if (!url || api.getBaseURL() !== apiBaseUrl(url)) return;
    const revision = ++instanceRevision.current;
    try {
      const { instanceDetails } = await api.instance.getLocalDetails();
      if (revision === instanceRevision.current && instanceUrlRef.current === url) {
        setInstance(instanceDetails);
        // the next start offers the same (its GIF providers, upload limits) before it asks
        jsonCache<IInstanceDetails>("instance", { instanceUrl: url }).set("details", instanceDetails);
      }
    } catch {
      // Keep the current settings until the next update or reconnect.
    }
  }, []);

  /**
   * Sign out here and on the instance. The instance ends the sign-in's
   * sessions and this phone's push registration; that is queued, so it
   * happens even if there is no connection right now.
   */
  const clearSession = useCallback(async () => {
    sessionRevision.current++;
    endPushSession();
    // a registration already on its way lands first, so the sign-out removes it
    await settlePushRegistrations().catch(() => undefined);
    const [savedInstance, refreshToken] = await Promise.all([storage.getInstanceUrl(), storage.getRefreshToken()]);
    if (savedInstance && refreshToken) await queueLogout({ instanceUrl: savedInstance, refreshToken });
    setLiveToken(null);
    setToken(null);
    setUser(null);
    clearAttachmentFiles();
    // anything shared in and not sent was this account's to send
    incomingShares.discard();
    clearSharedFiles();
    await Promise.all([
      storage.setToken(null),
      storage.setRefreshToken(null),
      storage.setSessionUserId(null),
      // pushes still on their way for this sign-in can no longer be opened
      storage.clearPushKey().catch(() => undefined),
    ]);
    // Clear message histories and conversation stacks belonging to the signed-out account.
    await dismissPushNotifications(() => true).catch(() => undefined);
  }, []);

  const boot = useCallback(async () => {
    setStatus("booting");
    setBootError(null);

    const url = await storage.getInstanceUrl();
    if (!url) {
      setStatus("needsInstance");
      return;
    }

    api.setBaseURL(apiBaseUrl(url));
    instanceUrlRef.current = url;
    setInstanceUrl(url);
    void jsonCache<IInstanceDetails>("instance", { instanceUrl: url })
      .get("details")
      .then((details) => {
        if (details && instanceUrlRef.current === url) setInstance((current) => current ?? details);
      });
    void refreshInstance();

    void flushPendingLogouts();

    // a session saved before sign-ins kept a refresh token can't be renewed or
    // carry notifications: sign in once more
    if (!(await storage.getRefreshToken())) {
      if (await storage.getToken()) await clearSession();
      setStatus("signedOut");
      return;
    }

    // A phone signed in before opens straight away on the account it kept (lib/diskCache), and
    // checks the session behind it. Only the instance refusing the sign-in signs it out; while
    // the instance can't be reached it stays on what it kept, and the socket catches up.
    const revision = sessionRevision.current;
    const savedUserId = await storage.getSessionUserId();
    const kept =
      savedUserId !== null
        ? await jsonCache<IUserOwn>("session", { instanceUrl: url, userId: savedUserId }).get("user")
        : null;
    const keptRevision = userRevision.current;
    const fromKept = kept !== null && kept.id === savedUserId;
    if (fromKept) {
      setLiveToken(await storage.getToken());
      setToken(liveToken);
      setUser(kept);
      setStatus("signedIn");
    }

    try {
      const renewed = await getSessionToken(url);
      if (revision !== sessionRevision.current) return;
      setLiveToken(renewed);
      const response = await api.auth.getCurrentUser();
      if (revision !== sessionRevision.current) return;
      await storage.setSessionUserId(response.user.id);
      // not always the saved one: the instance may have refused that, and had it renewed
      setToken(liveToken);
      setUser((previous) =>
        !fromKept || !previous || keptRevision === userRevision.current
          ? response.user
          : // what changed while this was asked for, from a socket event or a save, stays
            {
              ...response.user,
              activeStatus: previous.activeStatus,
              mobilePlatform: previous.mobilePlatform,
              statusMessage: previous.statusMessage,
              statusEmoji: previous.statusEmoji,
            },
      );
      setStatus("signedIn");
    } catch (error) {
      if (revision !== sessionRevision.current) return;
      if (error instanceof SessionEnded || SESSION_REJECTED_CODES.has(toApiErrorResponse(error).code)) {
        await clearSession();
        setStatus("signedOut");
        return;
      }
      if (fromKept) return;
      setBootError(`Couldn't reach ${instanceHost(url)}. Check your connection and try again.`);
      setStatus("unreachable");
    }
  }, [clearSession, refreshInstance]);

  useEffect(() => {
    void boot();
  }, [boot]);

  const selectInstance = useCallback(
    async (url: string): Promise<string | null> => {
      const previous = instanceUrlRef.current;
      instanceRevision.current++;
      api.setBaseURL(apiBaseUrl(url));

      let details: IInstanceDetails | undefined;
      try {
        details = (await api.instance.getLocalDetails()).instanceDetails;
      } catch {
        details = undefined;
      }

      if (!details) {
        if (previous) api.setBaseURL(apiBaseUrl(previous));
        return `Couldn't find a Refract instance at ${instanceHost(url)}.`;
      }

      // a session belongs to the instance that issued it
      if (previous !== url) await clearSession();

      await storage.setInstanceUrl(url);
      instanceUrlRef.current = url;
      setInstanceUrl(url);
      setInstance(details);
      setStatus("signedOut");
      return null;
    },
    [clearSession],
  );

  const login = useCallback(async (email: string, password: string): Promise<LoginResult> => {
    try {
      // the app stays signed in until it is signed out, rather than for a month
      const response = await api.auth.login(email.trim(), password, { persistent: true });

      if (response.interstitial) {
        return { notice: INTERSTITIAL_NOTICES[response.interstitial] };
      }
      if (!response.token || !response.refreshToken) {
        return { error: "The instance didn't return a session. Try again." };
      }

      sessionRevision.current++;
      setLiveToken(response.token);
      // a new sign-in gets a new push secret, made when it registers for notifications
      await storage.clearPushKey().catch(() => undefined);
      await Promise.all([
        storage.setToken(response.token),
        storage.setRefreshToken(response.refreshToken),
        storage.setSessionUserId(response.user.id),
      ]);
      setToken(response.token);
      setUser(response.user);
      setStatus("signedIn");
      return {};
    } catch (error) {
      return { error: toApiErrorResponse(error).message };
    }
  }, []);

  const logout = useCallback(async () => {
    await clearSession();
    setStatus(instanceUrlRef.current ? "signedOut" : "needsInstance");
  }, [clearSession]);

  const refreshUser = useCallback(async () => {
    const revision = userRevision.current;
    try {
      const response = await api.auth.getCurrentUser();
      setUser((previous) =>
        revision === userRevision.current || !previous
          ? response.user
          : {
              ...response.user,
              activeStatus: previous.activeStatus,
              mobilePlatform: previous.mobilePlatform,
              statusMessage: previous.statusMessage,
              statusEmoji: previous.statusEmoji,
            },
      );
    } catch {
      // keep what we have; the next socket event or reopen tries again
    }
  }, []);

  const updateUser = useCallback((patch: Partial<IUserOwn>) => {
    userRevision.current++;
    if (patch.activeStatus) setPushSuppressed(patch.activeStatus === "dnd");
    setUser((previous) =>
      previous && (patch.id === undefined || patch.id === previous.id) ? { ...previous, ...patch } : previous,
    );
  }, []);

  useEffect(() => setPushSuppressed(user?.activeStatus === "dnd"), [user?.activeStatus]);

  // kept so the next start opens straight away (see boot); wiped with the account's data at sign-out
  useEffect(() => {
    if (status === "signedIn" && user && instanceUrl) {
      jsonCache<IUserOwn>("session", { instanceUrl, userId: user.id }).set("user", user);
    }
  }, [status, user, instanceUrl]);

  // A session token lasts a week and the sign-in until it is signed out, so the app renews the
  // one from the other: on the way back from being closed or asleep, and whenever the instance
  // turns the session down while the app is running. Only the instance refusing the sign-in
  // itself signs out; while it can't be reached the session stays as it is.
  const renewSession = useCallback(
    async (refused?: string | null): Promise<string | null> => {
      const url = instanceUrlRef.current;
      if (!url || !liveToken) return null;
      try {
        const next = await getSessionToken(url, refused);
        // signed out while it was being fetched
        if (instanceUrlRef.current !== url || !liveToken) return null;
        if (next !== liveToken) {
          setLiveToken(next);
          // starting up and signing in publish theirs when they finish
          setToken((published) => (published ? next : published));
        }
        return next;
      } catch (error) {
        if (error instanceof SessionEnded) void logout();
        return null;
      }
    },
    [logout],
  );

  // a request refused for its session is repeated once with what this returns (see RESTClient)
  useEffect(() => {
    api.setUnauthorizedHandler(() => renewSession(liveToken));
    return () => api.setUnauthorizedHandler(null);
  }, [renewSession]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      void flushPendingLogouts();
      void renewSession();
    });
    return () => subscription.remove();
  }, [renewSession]);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      instanceUrl,
      instance,
      token,
      user,
      bootError,
      selectInstance,
      login,
      logout,
      retry: boot,
      renewSession,
      refreshUser,
      refreshInstance,
      updateUser,
    }),
    [
      status,
      instanceUrl,
      instance,
      token,
      user,
      bootError,
      selectInstance,
      login,
      logout,
      boot,
      renewSession,
      refreshUser,
      refreshInstance,
      updateUser,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const context = useContext(SessionContext);
  if (!context) throw new Error("useSession must be used within SessionProvider");
  return context;
}
