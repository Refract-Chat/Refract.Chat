import { TokenUtils, api, isSessionRejected, toApiErrorResponse } from "@refract-chat/sdk";

import { storage } from "./storage.ts";

/**
 * The one owner of this tab's sign-in: its credentials, where they are kept and renewing them.
 *
 * The rule the rest of the app relies on: a sign-in ends only when the instance refuses it
 * ("ended"). "unavailable" (offline, server trouble, rate limited) says nothing about it, so the
 * credentials stay and renewal is retried.
 *
 * Credentials are held in memory per tab. Storage is shared, so another tab can replace what is
 * there at any time: only a token of this tab's own sign-in is ever taken from it. Each renewal
 * replaces the refresh token, and a replaced one used again ends the sign-in, so a tab takes up
 * the newer token another tab stored for the same sign-in.
 */
export type RenewResult = { status: "renewed"; token: string } | { status: "ended" } | { status: "unavailable" };

interface ICredentials {
  accessToken: string;
  refreshToken: string | null;
  sessionOnly: boolean;
}

const RENEW_BEFORE_EXPIRY_MS = 24 * 60 * 60 * 1000;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 15 * 60_000;

let held: ICredentials | null = null;
let renewing: Promise<RenewResult> | null = null;
let failures = 0;
let retryAt = 0;

const resetBackoff = (): void => {
  failures = 0;
  retryAt = 0;
};

const storedUnder = (credentials: ICredentials) => (credentials.sessionOnly ? "sessionStorage" : "localStorage");

// a renewal replaces the refresh token but not the sign-in, which its `guid` names
const signInOf = (token: string | null) => (token ? (TokenUtils.decodeTokenPayload(token)?.guid ?? null) : null);
const sameSignIn = (a: string | null, b: string | null) => a === b || (!!signInOf(a) && signInOf(a) === signInOf(b));

// whether storage still holds this sign-in, rather than one another tab has put there since
const ownsStorage = (credentials: ICredentials) => sameSignIn(storage.get("refreshToken"), credentials.refreshToken);

const removeStored = (credentials: ICredentials): void => {
  if (!ownsStorage(credentials)) return;
  storage.remove("accessToken", storedUnder(credentials));
  storage.remove("refreshToken", storedUnder(credentials));
};

// "remember me", the default: kept in localStorage, and asked of the instance as a sign-in that lasts
const remembered = () => storage.get("rememberMe") !== "false";

const sameUser = (accessToken: string, refreshToken: string) =>
  TokenUtils.decodeTokenPayload(accessToken)?.userId === TokenUtils.decodeTokenPayload(refreshToken)?.userId;

export const authSession = {
  /** Whether a new sign-in should last until it is signed out ("remember me"). */
  remembered,

  /** Take on a new sign-in, kept as the "remember me" choice says. */
  adopt(accessToken: string, refreshToken: string): void {
    if (held) removeStored(held);
    renewing = null;
    api.clearToken();
    const sessionOnly = !remembered();
    held = { accessToken, refreshToken, sessionOnly };
    resetBackoff();
    storage.set("accessToken", accessToken, { sessionOnly });
    storage.set("refreshToken", refreshToken, { sessionOnly });
    api.setToken(accessToken);
  },

  /** Pick up the sign-in saved on this device, returning its session token. */
  restore(): string | null {
    renewing = null;
    held = null;
    api.clearToken();
    const accessToken = storage.get("accessToken");
    if (!accessToken) return null;
    const refreshToken = storage.get("refreshToken");
    held = {
      accessToken,
      // the two keys are written separately, so never pair a session with another account's sign-in
      refreshToken: refreshToken && sameUser(accessToken, refreshToken) ? refreshToken : null,
      sessionOnly: storage.isSessionOnly("accessToken"),
    };
    resetBackoff();
    api.setToken(accessToken);
    return accessToken;
  },

  /** Forget this tab's sign-in. Storage belonging to another tab's is left alone. */
  clear(): void {
    if (held) removeStored(held);
    else {
      storage.remove("accessToken");
      storage.remove("refreshToken");
    }
    held = null;
    renewing = null;
    resetBackoff();
    api.clearToken();
  },

  /** This tab's refresh token, which signing out on the server needs. */
  refreshToken(): string | null {
    return held?.refreshToken ?? null;
  },

  /** Whether the session token is near its end, or an earlier renewal is still owed. */
  dueForRenewal(): boolean {
    if (!held) return false;
    if (failures > 0) return true;
    const exp = TokenUtils.decodeTokenPayload(held.accessToken)?.exp ?? 0;
    return exp * 1000 - Date.now() <= RENEW_BEFORE_EXPIRY_MS;
  },

  /** Forget the backoff: something has changed (back online, or the user asked to retry). */
  resetBackoff,

  /** Exchange the refresh token for a new session token, one exchange at a time. */
  renew(): Promise<RenewResult> {
    if (renewing) return renewing;
    const credentials = held;
    if (!credentials?.refreshToken) return Promise.resolve({ status: credentials ? "ended" : "unavailable" });
    if (Date.now() < retryAt) return Promise.resolve({ status: "unavailable" });

    const attempt: Promise<RenewResult> = (async (): Promise<RenewResult> => {
      try {
        // another tab may have renewed this sign-in since, replacing the refresh token this one holds
        if (ownsStorage(credentials)) credentials.refreshToken = storage.get("refreshToken");
        const { token, refreshToken } = await api.auth.refreshSession(credentials.refreshToken!);
        // signed out or replaced meanwhile: this answer is about a sign-in that's gone
        if (held !== credentials || !token) return { status: "unavailable" };
        resetBackoff();
        if (ownsStorage(credentials)) {
          storage.set("accessToken", token, { sessionOnly: credentials.sessionOnly });
          if (refreshToken) storage.set("refreshToken", refreshToken, { sessionOnly: credentials.sessionOnly });
        }
        if (refreshToken) credentials.refreshToken = refreshToken;
        credentials.accessToken = token;
        api.setToken(token);
        return { status: "renewed", token };
      } catch (error) {
        if (held !== credentials) return { status: "unavailable" };
        console.error("Failed to renew session:", toApiErrorResponse(error).code);
        if (isSessionRejected(error)) return { status: "ended" };
        retryAt = Date.now() + Math.min(BACKOFF_BASE_MS * 2 ** failures++, BACKOFF_MAX_MS);
        return { status: "unavailable" };
      }
    })().finally(() => {
      if (renewing === attempt) renewing = null;
    });
    renewing = attempt;
    return attempt;
  },

  /** Call when another tab removes the sign-in this tab is using. */
  onRemovedElsewhere(callback: () => void): () => void {
    const name = storage.nameOf("refreshToken");
    const listener = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage || event.key !== name || event.newValue !== null) return;
      if (held && !held.sessionOnly && sameSignIn(held.refreshToken, event.oldValue)) callback();
    };
    window.addEventListener("storage", listener);
    return () => window.removeEventListener("storage", listener);
  },
};
