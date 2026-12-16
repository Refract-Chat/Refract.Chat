import { emojiToken, parseEmojis, parseEmojiShortcodes, MediaType, guidInstance } from "@refract-chat/sdk";

import database from "../../models";
import FederationMedia from "./media";
import FederationClient, { FederationRequestError } from "./client";
import FederationPolicy from "./policy";
import EmojiPackService from "../services/emojiPack";
import { MAX_MESSAGE_CONTENT_LENGTH } from "./schema";
import InstanceRegistry from "./registry";
import storage from "../redis/redis";

const MAX_NEW_REFERENCES = 32;
const LOOKUP_CONCURRENCY = 4;
const LOOKUP_COOLDOWN_SECONDS = 60;
let activeLookups = 0;
const waitingLookups: (() => void)[] = [];

/** Share the ceiling across messages handled in this process. */
async function withLookupSlot(work: () => Promise<void>): Promise<void> {
  if (activeLookups >= LOOKUP_CONCURRENCY) await new Promise<void>((resolve) => waitingLookups.push(resolve));
  else activeLookups++;
  try {
    await work();
  } finally {
    const next = waitingLookups.shift();
    if (next) next();
    else activeLookups--;
  }
}

/** Preserve the sender's image when another instance has the same shortcode. */
export async function toFederatedEmojis(content: string, localSource = true): Promise<string> {
  const shortcodes = parseEmojiShortcodes(content);
  if (!shortcodes.length) return content;
  let bytes = Buffer.byteLength(content);
  const maxBytes = Math.max(65535, bytes);
  // Use the same pack/name order as clients, including case-insensitive
  // collisions in older SQLite catalogues.
  const byName = new Map(
    (localSource ? await EmojiPackService.listVisible() : []).flatMap((pack) =>
      pack.emojis.map((emoji) => [emoji.name.toLowerCase(), emoji] as const),
    ),
  );
  for (const shortcode of shortcodes.reverse()) {
    const emoji = byName.get(shortcode.name.toLowerCase());
    let token = emojiToken({
      name: shortcode.name,
      mediaGuid: emoji?.media?.guid ?? null,
      extension: emoji?.media?.extension ?? null,
    });
    const previousLength = shortcode.end - shortcode.start;
    if (
      content.length - previousLength + token.length > MAX_MESSAGE_CONTENT_LENGTH ||
      bytes - previousLength + token.length > maxBytes
    ) {
      token = `[${shortcode.name}]`;
    }
    bytes += token.length - previousLength;
    content = content.slice(0, shortcode.start) + token + content.slice(shortcode.end);
  }
  return content;
}

/** Register public emoji files without importing them into the receiver's packs. */
export async function fromFederatedEmojis(content: string): Promise<string> {
  let bytes = Buffer.byteLength(content);
  const maxBytes = Math.max(65535, bytes);
  // Older peers supply no identity for shortcodes. Keep the label instead of
  // silently displaying a different picture from our local packs.
  for (const shortcode of parseEmojiShortcodes(content).reverse()) {
    let token = emojiToken({ name: shortcode.name, mediaGuid: null, extension: null });
    const previousLength = shortcode.end - shortcode.start;
    if (
      content.length - previousLength + token.length > MAX_MESSAGE_CONTENT_LENGTH ||
      bytes - previousLength + token.length > maxBytes
    )
      token = `[${shortcode.name}]`;
    bytes += token.length - previousLength;
    content = content.slice(0, shortcode.start) + token + content.slice(shortcode.end);
  }
  const unique = new Map(parseEmojis(content).map((emoji) => [emoji.mediaGuid, emoji]));
  const refs = [...unique.values()].filter((emoji) => emoji.mediaGuid && emoji.extension);
  if (!refs.length) return content;
  const existing = new Set(
    (
      await database.Media.findAll({
        where: { guid: refs.map((emoji) => emoji.mediaGuid) },
        attributes: ["guid"],
      })
    ).map((media: any) => media.guid),
  );
  const missing = refs.filter((emoji) => !existing.has(emoji.mediaGuid));
  if (!missing.length) return content;
  const domains = [...new Set(missing.map((emoji) => guidInstance(emoji.mediaGuid!)!))];
  // A user-supplied token must not trigger discovery of an arbitrary host.
  // A third-party source becomes usable after this instance has established trust with it.
  const trusted = new Set(
    (await database.Instance.findAll({ where: { baseUrl: domains } }))
      .filter(
        (instance: any) =>
          instance.publicKey &&
          instance.federationUrl &&
          InstanceRegistry.isTrusted(instance) &&
          FederationPolicy.isAllowed(instance.baseUrl),
      )
      .map((instance: any) => instance.baseUrl),
  );
  const candidates = missing
    .filter((emoji) => trusted.has(guidInstance(emoji.mediaGuid!)!))
    .slice(0, MAX_NEW_REFERENCES);
  await Promise.all(
    candidates.map((emoji) =>
      withLookupSlot(async () => {
        if (await database.Media.findOne({ where: { guid: emoji.mediaGuid }, attributes: ["id"] })) return;
        // Claimed before the request, so concurrent messages and other workers
        // share the same failure cooldown. Successful lookups use the saved row.
        if (!(await storage.federation.throttle(`emoji-metadata:${emoji.mediaGuid}`, LOOKUP_COOLDOWN_SECONDS))) return;
        try {
          const { media } = await FederationClient.request(
            guidInstance(emoji.mediaGuid!)!,
            "GET",
            `/media/custom_emoji/${encodeURIComponent(emoji.mediaGuid!)}?metadata=true`,
            { expect: "emojiMedia" },
          );
          if (media.guid === emoji.mediaGuid && media.extension === emoji.extension)
            await FederationMedia.upsertRef(media);
        } catch (error) {
          // An unavailable emoji must not prevent delivery of the surrounding message.
          if (!(error instanceof FederationRequestError)) throw error;
        }
      }),
    ),
  );
  return content;
}
