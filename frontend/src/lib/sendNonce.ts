/** How long a failed message's nonce is kept for sending it again. */
const KEEP_FAILED_MS = 30 * 60 * 1000;

function randomNonce(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // randomUUID needs a secure context; a LAN address over http isn't one
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The nonce sent with each message. Sending the same message again after it
 * failed keeps its nonce, so if the first try did arrive (its answer was what
 * got lost), a channel on another instance stores it once, not twice. Anything
 * changed about it makes it a new message, with a new nonce.
 */
function createSendNonces() {
  const failed = new Map<string, { nonce: string; at: number }>();
  const keyOf = (channelId: number, content: string, mediaIds?: number[], replyToMessageId?: number | null) =>
    JSON.stringify([channelId, content, mediaIds ?? [], replyToMessageId ?? null]);

  return {
    /** The nonce to send this message with, and what to call once it is known whether it went. */
    take(channelId: number, content: string, mediaIds?: number[], replyToMessageId?: number | null) {
      const now = Date.now();
      for (const [key, entry] of failed) if (now - entry.at > KEEP_FAILED_MS) failed.delete(key);
      const key = keyOf(channelId, content, mediaIds, replyToMessageId);
      const nonce = failed.get(key)?.nonce ?? randomNonce();
      return {
        nonce,
        sent: () => failed.delete(key),
        failed: () => failed.set(key, { nonce, at: Date.now() }),
      };
    },
  };
}

/** Shared by every composer, so the same message sent again from either pane keeps its nonce. */
export const sendNonces = createSendNonces();
