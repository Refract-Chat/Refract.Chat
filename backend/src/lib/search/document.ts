import { parseGifs } from "@refract-chat/sdk";

import type { MessageSearchDocument } from "./engine";
import { toEpochMs } from "../utils";

const MENTION_TOKEN = /<@(?:user|role):\d+>/g;

/**
 * The words of a message, for the index.
 *
 * Mention and GIF tokens are blanked out rather than removed: they are ASCII,
 * so spaces of the same length keep every offset the index reports pointing at
 * the same place in the real content, which is what the client highlights.
 */
export function toSearchableText(content: string | null | undefined): string {
  if (!content) return "";

  let text = content.replace(MENTION_TOKEN, (token) => " ".repeat(token.length));
  for (const gif of parseGifs(text).reverse()) {
    text = text.slice(0, gif.start) + " ".repeat(gif.end - gif.start) + text.slice(gif.end);
  }
  return text;
}

export function toMessageSearchDocument(message: {
  id: number;
  channelId: number;
  createdBy: number | null;
  createdAt: Date | string | number;
  content: string | null;
  serverId: number | null;
  hasMedia: boolean;
}): MessageSearchDocument {
  return {
    id: message.id,
    channelId: message.channelId,
    serverId: message.serverId ?? 0,
    authorId: message.createdBy,
    createdAt: toEpochMs(message.createdAt) ?? 0,
    content: toSearchableText(message.content),
    hasMedia: message.hasMedia,
  };
}
