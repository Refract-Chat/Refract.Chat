import { api, type ICustomEmoji, type IEmojiPack } from "@refract-chat/sdk";

import { createKeyedStore } from "./dataStore.ts";

/**
 * The instance's custom emoji packs, and every emoji in them by name and id.
 * Emoji from every pack resolve in message content, even a disabled one:
 * switching a pack off (a preference, see hooks/useEmojiPacks) hides it from
 * the picker, it does not break messages other people already sent with it.
 * The packs are the same for every account, so signing in as someone else
 * keeps them; the startup load reads them again.
 */
export interface EmojiCatalog {
  packs: IEmojiPack[];
  /** flattened, for name lookups when rendering `:name:` in message content */
  emojis: ICustomEmoji[];
  /** by lower-case name */
  byName: Record<string, ICustomEmoji>;
  byId: Record<number, ICustomEmoji>;
}

function catalogOf(packs: IEmojiPack[]): EmojiCatalog {
  const emojis = packs.flatMap((pack) => pack.emojis);
  const byName: Record<string, ICustomEmoji> = {};
  const byId: Record<number, ICustomEmoji> = {};
  emojis.forEach((emoji) => {
    byName[emoji.name.toLowerCase()] = emoji;
    byId[emoji.id] = emoji;
  });
  return { packs, emojis, byName, byId };
}

const NO_EMOJI = catalogOf([]);
const CATALOG = "local";
const catalog = createKeyedStore<typeof CATALOG, EmojiCatalog>();

const current = () => catalog.get(CATALOG) ?? NO_EMOJI;

async function load(): Promise<void> {
  try {
    const res = await api.emoji.listEmojis();
    catalog.set(CATALOG, catalogOf(res.packs ?? []));
  } catch (error) {
    console.debug("failed to load custom emojis:", error);
  }
}

export const emojiStore = {
  subscribe: catalog.subscribe,
  /** every pack and emoji, the same object until the packs change */
  get: (): EmojiCatalog => current(),
  /** for socket handlers: an emoji by id, whichever pack it is in */
  byId: (id: number): ICustomEmoji | undefined => current().byId[id],
  load,
  events: () => ({}),
  /** another account on the same instance sees the same packs */
  clear() {},
};
