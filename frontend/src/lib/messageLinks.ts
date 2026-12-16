import { api, isGuidOfType, toApiErrorResponse } from "@refract-chat/sdk";
import { toast } from "sonner";

import { resolvePublicAppUrl } from "./storage.ts";

/**
 * Links to one message: `<instance>/message/<guid>`.
 *
 * A link names the message by its GUID, never by where it is, so it carries
 * nothing a reader couldn't already see. Following one asks this instance
 * where the message is, which it answers only for someone who can read it,
 * then opens it the way any other jump does: the channel's own checks, and
 * an 18+ channel's warning, still come first.
 */

export interface MessageLocation {
  channelId: number;
  messageId: number;
  serverId: number | null;
}

/** the address someone opens to see a message; the instance's web address, as with invite links */
export const messageLinkUrl = (guid: string, base: string = resolvePublicAppUrl()) =>
  `${base.replace(/\/+$/, "")}/message/${encodeURIComponent(guid)}`;

/**
 * The message GUID a link names, for a link to this instance only. Anything
 * else, a lookalike path on another host included, is an ordinary link.
 */
export function messageGuidFromLink(href: string, base: string = resolvePublicAppUrl()): string | null {
  let url: URL;
  let home: URL;
  try {
    url = new URL(href, base);
    home = new URL(base);
  } catch {
    return null;
  }
  if (url.origin !== home.origin || url.search || url.username || url.password) return null;
  const prefix = `${home.pathname.replace(/\/+$/, "")}/message/`;
  if (!url.pathname.startsWith(prefix)) return null;
  const rest = url.pathname.slice(prefix.length);
  if (!rest || rest.includes("/")) return null;
  let guid: string;
  try {
    guid = decodeURIComponent(rest);
  } catch {
    return null;
  }
  return isGuidOfType(guid, "message") ? guid : null;
}

type OpenMessage = (location: MessageLocation) => void;

// the shell opens messages; one found before the shell is up (a link opened
// from outside the app lands on its own page first) waits for it
let opener: OpenMessage | null = null;
let waiting: MessageLocation | null = null;

export const messageLinks = {
  /** the shell's way to open a message; a link followed before it was set opens now */
  setOpener(next: OpenMessage): () => void {
    opener = next;
    if (waiting) {
      const location = waiting;
      waiting = null;
      next(location);
    }
    return () => {
      if (opener === next) opener = null;
    };
  },

  /** find the message a link names and open it, or say why not; false when it can't be */
  async open(guid: string): Promise<boolean> {
    try {
      const { messageId, channelId, serverId } = await api.message.locateMessage(guid);
      const location = { messageId, channelId, serverId: serverId ?? null };
      if (opener) opener(location);
      else waiting = location;
      return true;
    } catch (error) {
      const { code } = toApiErrorResponse(error);
      toast.error(
        code === "message_not_found"
          ? "That message isn't here, or you can't see it."
          : "Couldn't open that message link. Try again.",
      );
      return false;
    }
  },

  /** on sign-out: a message found for one account is never opened for the next */
  clear() {
    waiting = null;
  },
};
