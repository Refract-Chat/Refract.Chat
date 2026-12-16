import { ApiService, TokenUtils, isSessionRejected } from "@refract-chat/sdk";

import { apiBaseUrl } from "./instance";
import { storage, type PendingLogout } from "./storage";

/** The sign-in is over: signed out elsewhere, revoked, or the account can no longer sign in. */
export class SessionEnded extends Error {}

/** Refresh a little before the session runs out, so a request never carries one that just did. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * A session refused this soon after it was issued is not exchanged for another:
 * the instance is turning down what it has just handed out, and each new one
 * would be refused and asked for again, in a loop (a socket reconnects on every
 * new session).
 */
const REFUSED_NEW_SESSION_MS = 30 * 1000;

let refreshing: Promise<string> | null = null;
let issued: { token: string; at: number } | null = null;

function clientFor(instanceUrl: string, token?: string): ApiService {
  const client = new ApiService();
  client.setBaseURL(apiBaseUrl(instanceUrl));
  if (token) client.setToken(token);
  return client;
}

const runsOutSoon = (token: string) => {
  const exp = TokenUtils.decodeTokenPayload(token)?.exp;
  return !exp || exp * 1000 - Date.now() < REFRESH_MARGIN_MS;
};

/**
 * The stored session token, refreshed first from the sign-in's refresh token
 * when it is about to run out. A sign-in lasts until it is signed out or
 * revoked; only then does this throw SessionEnded. Other failures (offline,
 * instance down) throw as they are, and the saved credentials stay.
 *
 * `refused` is a session token the instance has just turned down. Its expiry
 * no longer says anything, so it is refreshed whatever that reads, unless a
 * newer one has been saved since (another request, or the background task).
 *
 * No React here: the app's session and its background notification task both
 * use it, one refresh at a time.
 */
export async function getSessionToken(instanceUrl: string, refused?: string | null): Promise<string> {
  const token = await storage.getToken();
  if (token && token !== refused && !runsOutSoon(token)) return token;
  if (refused && refused === issued?.token && Date.now() - issued.at < REFUSED_NEW_SESSION_MS)
    throw new Error("The instance refused the session it had just issued.");
  refreshing ??= (async () => {
    const refreshToken = await storage.getRefreshToken();
    if (!refreshToken) throw new SessionEnded();
    try {
      const renewed = await clientFor(instanceUrl).auth.refreshSession(refreshToken);
      const next = renewed.token;
      // each refresh replaces the refresh token, and the replaced one used again ends the sign-in
      if (renewed.refreshToken) await storage.setRefreshToken(renewed.refreshToken);
      await storage.setToken(next);
      issued = { token: next, at: Date.now() };
      return next;
    } catch (error) {
      if (isSessionRejected(error)) throw new SessionEnded();
      throw error;
    }
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** Whether the instance answered (any status but a server error), so trying again would change nothing. */
const answered = (error: unknown) => {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return typeof status === "number" && status < 500;
};

/**
 * End a sign-in on its instance: its sessions and this phone's push
 * registration go with it. Saved first and sent after, so signing out is
 * instant and survives having no connection: it is tried again at every start
 * and return to the app until the instance has it, and the phone stops getting
 * that account's notifications then.
 */
export async function queueLogout(logout: PendingLogout): Promise<void> {
  await storage.setPendingLogouts([...(await storage.getPendingLogouts()), logout]);
  // one already under way may have read the list before this joined it
  void flushPendingLogouts().then(flushPendingLogouts);
}

let flushing: Promise<void> | null = null;

/** Send the sign-outs still waiting for their instance. */
export function flushPendingLogouts(): Promise<void> {
  flushing ??= (async () => {
    const pending = await storage.getPendingLogouts();
    if (!pending.length) return;
    const remaining: PendingLogout[] = [];
    for (const logout of pending) {
      try {
        await clientFor(logout.instanceUrl).auth.logout(logout.refreshToken);
      } catch (error) {
        if (!answered(error)) remaining.push(logout);
      }
    }
    // keep any sign-out saved while these were being tried
    const added = (await storage.getPendingLogouts()).filter(
      (entry) => !pending.some((tried) => tried.refreshToken === entry.refreshToken),
    );
    await storage.setPendingLogouts([...remaining, ...added]);
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
