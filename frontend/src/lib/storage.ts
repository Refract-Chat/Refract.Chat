import { electronAPI } from "./electron.ts";

type StorageSchema = {
  serverUrl: string;

  accessToken: string;
  refreshToken: string;

  userPreferences: string;

  rememberMe: "true" | "false";
  rememberedEmail: string;

  oauthProvider: string;
  oauthCode: string;
  oauthState: string;
};

const STORAGE_KEYS: Record<keyof StorageSchema, string> = {
  serverUrl: "server_url",

  accessToken: "auth_token",
  refreshToken: "refresh_token",

  userPreferences: "user_preferences",

  rememberMe: "remember_me",
  rememberedEmail: "remembered_email",

  oauthProvider: "oauth_provider",
  oauthCode: "oauth_code",
  oauthState: "oauth_state",
};

export type StorageKey = keyof StorageSchema;

type WebStorageArea = "localStorage" | "sessionStorage";

const getArea = (area: WebStorageArea): Storage | null => {
  try {
    return typeof window !== "undefined" ? (window[area] ?? null) : null;
  } catch {
    // accessing the storage object itself throws when site data is blocked
    return null;
  }
};

const getItem = (key: string, area: WebStorageArea = "localStorage"): string | null => {
  try {
    return getArea(area)?.getItem(key) ?? null;
  } catch {
    return null;
  }
};

const setItem = (key: string, value: string, area: WebStorageArea = "localStorage"): void => {
  try {
    getArea(area)?.setItem(key, value);
  } catch {
    // ignore storage write failures (e.g. private mode quota restrictions)
  }
};

const removeItem = (key: string, area: WebStorageArea = "localStorage"): void => {
  try {
    getArea(area)?.removeItem(key);
  } catch {
    // ignore storage removal failures
  }
};

// just the raw value or null
export function getCurrentServerUrl(): string | null {
  return storage.get("serverUrl");
}

// used for media urls and api base url in electron, will resolve to current server URL or default if running in electron and no URL set
export function resolveServerUrl(): string {
  const current = getCurrentServerUrl();
  if (current) return current;

  // if no URL set, and we're in electron, default to localhost (or app.refract if not running locally)
  if (electronAPI.isElectron()) {
    return getElectronDefaultServerUrl();
  }

  // otherwise return empty string so API calls fail clearly instead of accidentally hitting production
  return "";
}

/**
 * base api URL in the format: {serverUrl}/api/v1
 */
export function resolveApiBaseUrl(): string {
  const base = resolveServerUrl().replace(/\/$/, "");
  if (!base) return "";
  return `${base}/api/v1`;
}

/**
 * Where people open this instance in a browser, for links meant to be shared
 * (invites). The desktop app runs from a file, so its own address would be
 * file:///...; it uses the server it talks to instead.
 */
export function resolvePublicAppUrl(): string {
  if (electronAPI.isElectron()) return resolveServerUrl().replace(/\/+$/, "");
  return window.location.origin;
}

/**
 * base socket URL, used for socket.io initialization
 */
export function resolveSocketUrl(): string {
  const base = resolveServerUrl().replace(/\/$/, "");
  if (!base && !electronAPI.isElectron()) {
    return window.location.origin;
  }
  return base;
}

// this is just a helper that will get
export const getElectronDefaultServerUrl = (): string => {
  if (
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
  ) {
    return "http://localhost:3001";
  }

  return "https://app.refract.chat";
};

/**
 * Values normally persist in localStorage. `sessionOnly` writes go to sessionStorage instead, which the
 * browser clears when it closes (signing in without "remember me"). Reads prefer this tab's own
 * sessionStorage, so a sign-in held only here isn't mistaken for one another tab remembered.
 */
export const storage = {
  get<K extends StorageKey>(key: K): StorageSchema[K] | null {
    const name = STORAGE_KEYS[key];
    return (getItem(name, "sessionStorage") ?? getItem(name)) as StorageSchema[K] | null;
  },

  set<K extends StorageKey>(key: K, value: StorageSchema[K], options?: { sessionOnly?: boolean }): void {
    const name = STORAGE_KEYS[key];
    if (options?.sessionOnly) return setItem(name, value, "sessionStorage");
    // localStorage is shared with other tabs, so a session-only write above must leave it alone
    removeItem(name, "sessionStorage");
    setItem(name, value);
  },

  /** Removes from both areas, or only `area` when another tab may rely on the other. */
  remove(key: StorageKey, area?: WebStorageArea): void {
    if (area !== "sessionStorage") removeItem(STORAGE_KEYS[key]);
    if (area !== "localStorage") removeItem(STORAGE_KEYS[key], "sessionStorage");
  },

  has(key: StorageKey): boolean {
    const value = storage.get(key);
    return !!value && value.trim().length > 0;
  },

  /** Whether `key` is held only for this browser session. */
  isSessionOnly(key: StorageKey): boolean {
    return getItem(STORAGE_KEYS[key], "sessionStorage") !== null;
  },

  /** The name `key` is stored under, to match against `storage` events from other tabs. */
  nameOf(key: StorageKey): string {
    return STORAGE_KEYS[key];
  },
};
