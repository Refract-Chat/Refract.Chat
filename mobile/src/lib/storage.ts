import AsyncStorage from "@react-native-async-storage/async-storage";
import type { InitialState } from "@react-navigation/native";
import { requireOptionalNativeModule } from "expo";
import { PUSH_KEY_BYTES, encodePushKey, isValidPushKey } from "@refract-chat/sdk";

const KEYS = {
  instanceUrl: "refract.instanceUrl",
  recentInstances: "refract.recentInstances",
  // SecureStore keys may only contain letters, digits, ".", "-" and "_"
  sessionToken: "refract.sessionToken",
  // the sign-in itself: lasts until signed out, and mints new session tokens
  refreshToken: "refract.refreshToken",
  sessionUserId: "refract.sessionUserId",
  // sign-ins ended while offline, still to be ended on their instance
  pendingLogouts: "refract.pendingLogouts",
  // the server last opened, per instance and account
  lastServer: (instanceUrl: string, userId: number) => `refract.lastServer:${instanceUrl}:${userId}`,
  // the tab and conversation last open, per instance and account (navigation/lastPlace)
  lastPlace: (instanceUrl: string, userId: number) => `refract.lastPlace:${instanceUrl}:${userId}`,
  // the colour theme last shown, so starting up doesn't flash Fusion's first
  appearance: "refract.appearance",
  // this phone's own settings (Settings), never synced to the account
  deviceSettings: "refract.deviceSettings",
  pushDeviceId: "refract.pushDeviceId",
} as const;

const MAX_RECENT_INSTANCES = 5;
const MAX_PENDING_LOGOUTS = 5;

/**
 * This sign-in's push secret. Its own keychain service, readable after the
 * phone's first unlock, so the iOS notification service extension can open a
 * push that arrives while the phone is locked; the extension reads the item
 * expo-secure-store writes, service `refract.push:no-auth` and account
 * `pushKey` (see ios-extensions/NotificationService). Kept to this device.
 */
export const PUSH_KEY_ITEM = { service: "refract.push", name: "pushKey" } as const;

export interface PendingLogout {
  instanceUrl: string;
  refreshToken: string;
}
let pushDeviceIdPromise: Promise<string> | null = null;

// The session token belongs in the platform keystore. A development build made
// before expo-secure-store was added has no such native module, and importing it
// there throws, so check first and fall back to AsyncStorage rather than crash.
const hasSecureStore = requireOptionalNativeModule("ExpoSecureStore") != null;

async function secureStore() {
  return hasSecureStore ? await import("expo-secure-store") : null;
}

async function pushKeyOptions() {
  const store = await secureStore();
  return {
    keychainService: PUSH_KEY_ITEM.service,
    keychainAccessible: store?.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  };
}

async function readSecret(key: string): Promise<string | null> {
  const store = await secureStore();
  return store ? store.getItemAsync(key) : AsyncStorage.getItem(key);
}

async function readJson(key: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse((await AsyncStorage.getItem(key)) ?? "null");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function writeSecret(key: string, value: string | null): Promise<void> {
  const store = await secureStore();
  if (value === null) {
    await (store ? store.deleteItemAsync(key) : AsyncStorage.removeItem(key));
  } else {
    await (store ? store.setItemAsync(key, value) : AsyncStorage.setItem(key, value));
  }
}

export const storage = {
  readPushDeviceId: () => AsyncStorage.getItem(KEYS.pushDeviceId),

  getPushDeviceId(): Promise<string> {
    // An installation identifier, not an authentication credential. Keep it across logout and token rotation.
    pushDeviceIdPromise ??= (async () => {
      const saved = await AsyncStorage.getItem(KEYS.pushDeviceId);
      if (saved) return saved;
      const id = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
      await AsyncStorage.setItem(KEYS.pushDeviceId, id);
      return id;
    })().catch((error) => {
      pushDeviceIdPromise = null;
      throw error;
    });
    return pushDeviceIdPromise;
  },
  getInstanceUrl: () => AsyncStorage.getItem(KEYS.instanceUrl),

  async setInstanceUrl(url: string | null): Promise<void> {
    if (url === null) {
      await AsyncStorage.removeItem(KEYS.instanceUrl);
      return;
    }
    await AsyncStorage.setItem(KEYS.instanceUrl, url);

    const recent = await storage.getRecentInstances();
    const next = [url, ...recent.filter((entry) => entry !== url)].slice(0, MAX_RECENT_INSTANCES);
    await AsyncStorage.setItem(KEYS.recentInstances, JSON.stringify(next));
  },

  async getRecentInstances(): Promise<string[]> {
    try {
      const parsed = JSON.parse((await AsyncStorage.getItem(KEYS.recentInstances)) ?? "[]");
      return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
    } catch {
      return [];
    }
  },

  getToken: () => readSecret(KEYS.sessionToken),
  setToken: (token: string | null) => writeSecret(KEYS.sessionToken, token),

  getRefreshToken: () => readSecret(KEYS.refreshToken),
  setRefreshToken: (token: string | null) => writeSecret(KEYS.refreshToken, token),

  async getSessionUserId(): Promise<number | null> {
    const value = Number(await AsyncStorage.getItem(KEYS.sessionUserId));
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  },
  setSessionUserId: (userId: number | null) =>
    userId === null
      ? AsyncStorage.removeItem(KEYS.sessionUserId)
      : AsyncStorage.setItem(KEYS.sessionUserId, String(userId)),

  async getPendingLogouts(): Promise<PendingLogout[]> {
    try {
      const parsed: unknown = JSON.parse((await readSecret(KEYS.pendingLogouts)) ?? "[]");
      return Array.isArray(parsed)
        ? parsed.filter(
            (entry): entry is PendingLogout =>
              typeof entry?.instanceUrl === "string" && typeof entry?.refreshToken === "string",
          )
        : [];
    } catch {
      return [];
    }
  },
  setPendingLogouts: (logouts: PendingLogout[]) =>
    writeSecret(KEYS.pendingLogouts, logouts.length ? JSON.stringify(logouts.slice(-MAX_PENDING_LOGOUTS)) : null),

  /** This sign-in's push secret, made on first use. Null where the keystore is missing (old development builds). */
  async getOrCreatePushKey(): Promise<string | null> {
    const store = await secureStore();
    if (!store) return null;
    const options = await pushKeyOptions();
    const saved = await store.getItemAsync(PUSH_KEY_ITEM.name, options);
    if (saved && isValidPushKey(saved)) return saved;
    const { getRandomBytes } = await import("expo-crypto");
    const created = encodePushKey(getRandomBytes(PUSH_KEY_BYTES));
    await store.setItemAsync(PUSH_KEY_ITEM.name, created, options);
    return created;
  },

  async getPushKey(): Promise<string | null> {
    const store = await secureStore();
    return store ? store.getItemAsync(PUSH_KEY_ITEM.name, await pushKeyOptions()) : null;
  },

  /** Forget the secret when the sign-in ends: pushes still in flight for it can no longer be opened. */
  async clearPushKey(): Promise<void> {
    const store = await secureStore();
    if (store) await store.deleteItemAsync(PUSH_KEY_ITEM.name, await pushKeyOptions());
  },

  async getLastServerId(instanceUrl: string, userId: number): Promise<number | null> {
    const value = Number(await AsyncStorage.getItem(KEYS.lastServer(instanceUrl, userId)));
    return Number.isInteger(value) && value > 0 ? value : null;
  },

  setLastServerId: (instanceUrl: string, userId: number, serverId: number) =>
    AsyncStorage.setItem(KEYS.lastServer(instanceUrl, userId), String(serverId)),

  /** Where the account signed in on this phone last was. */
  async getLastPlace(): Promise<InitialState | null> {
    const [instanceUrl, userId] = await Promise.all([storage.getInstanceUrl(), storage.getSessionUserId()]);
    if (!instanceUrl || userId === null) return null;
    return (await readJson(KEYS.lastPlace(instanceUrl, userId))) as InitialState | null;
  },

  setLastPlace: (instanceUrl: string, userId: number, place: InitialState) =>
    AsyncStorage.setItem(KEYS.lastPlace(instanceUrl, userId), JSON.stringify(place)),

  getAppearance: () => readJson(KEYS.appearance),
  setAppearance: (appearance: { colorTheme?: string; colorCss?: string } | null) =>
    appearance
      ? AsyncStorage.setItem(KEYS.appearance, JSON.stringify(appearance))
      : AsyncStorage.removeItem(KEYS.appearance),

  getDeviceSettings: () => readJson(KEYS.deviceSettings),
  setDeviceSettings: (settings: object) => AsyncStorage.setItem(KEYS.deviceSettings, JSON.stringify(settings)),
};
