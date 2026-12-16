import { useEffect, useSyncExternalStore } from "react";

import { api, type ICustomEmoji, type IEmojiPack } from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { diskCache } from "../lib/diskCache";

/** The instance's custom emoji packs, and every emoji in them by name and id, as the web's emojiStore holds them. */
export interface EmojiSnapshot {
  packs: IEmojiPack[];
  emoji: ICustomEmoji[];
  /** by lower-case name, for `:name:` in message content */
  byName: ReadonlyMap<string, ICustomEmoji>;
  byId: ReadonlyMap<number, ICustomEmoji>;
}

function snapshotOf(packs: IEmojiPack[]): EmojiSnapshot {
  const emoji = packs.flatMap((pack) => pack.emojis);
  return {
    packs,
    emoji,
    byName: new Map(emoji.map((item) => [item.name.toLowerCase(), item])),
    byId: new Map(emoji.map((item) => [item.id, item])),
  };
}

const EMPTY = snapshotOf([]);
const CACHE_MAX_AGE_MS = 5 * 60 * 1000;
const CATALOGUE = "catalogue";

function createStore(instanceUrl: string | null) {
  let snapshot = EMPTY;
  // the packs as last shown, to tell whether an answer changed anything
  let shown: string | null = null;
  let loadedAt: number | null = null;
  let pending: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  // every account on an instance sees the same packs
  const cache = instanceUrl ? diskCache("emoji", { instanceUrl }) : null;
  const show = (packs: IEmojiPack[], text: string) => {
    shown = text;
    snapshot = snapshotOf(packs);
    listeners.forEach((listener) => listener());
  };

  // the catalogue this phone last saw, until the instance answers
  void cache
    ?.readJson<IEmojiPack[]>(CATALOGUE)
    .then((packs) => {
      if (Array.isArray(packs) && loadedAt === null) show(packs, JSON.stringify(packs));
    })
    .catch(() => undefined);

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load(refresh = false) {
      if (pending || (!refresh && loadedAt !== null && Date.now() - loadedAt < CACHE_MAX_AGE_MS)) return;
      pending = api.emoji
        .listEmojis()
        .then((response) => {
          loadedAt = Date.now();
          const text = JSON.stringify(response.packs);
          // the same packs again change nothing, so no message draws again
          if (text === shown) return;
          show(response.packs, text);
          void cache?.writeJson(CATALOGUE, response.packs).catch(() => undefined);
        })
        .catch(() => undefined)
        .finally(() => {
          pending = null;
        });
    },
  };
}

// A whole conversation and the reaction picker share one request. A result
// arriving after an account/instance switch only updates its original store.
let current: { key: string; store: ReturnType<typeof createStore> } | null = null;
const emptyStore = createStore(null);

/**
 * The instance's custom emoji, shown from this phone's copy straight away and
 * refreshed from the instance once it is five minutes old, or whenever
 * `refresh` turns true (a picker opening), so deleted emoji leave it.
 */
export function useCustomEmoji(refresh = false): EmojiSnapshot {
  const { instanceUrl, user, status } = useSession();
  const key = status === "signedIn" && instanceUrl && user ? `${instanceUrl}\0${user.id}` : null;
  if (!key) current = null;
  if (key && current?.key !== key) current = { key, store: createStore(instanceUrl) };
  const store = key ? current!.store : emptyStore;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  useEffect(() => {
    if (key) store.load(refresh);
  }, [key, store, refresh]);

  return snapshot;
}
