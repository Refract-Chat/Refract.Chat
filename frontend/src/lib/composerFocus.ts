/**
 * Put the caret in a conversation's message box once it opens, for someone who
 * picked a person or text channel to talk in (the friends list, the channel
 * list, the launcher) and should be able to start typing straight away.
 *
 * The conversation may already be on screen, or open a moment later while its
 * DM is looked up or created, so a request waits briefly for the conversation's
 * message box to appear. Other ways of changing channel - a notification, a
 * jump to a message - leave focus alone.
 */

// long enough for a DM to be created on a slow connection, short enough that a
// request whose conversation never opened cannot surprise anyone later
const REQUEST_LIFETIME_MS = 5000;

type Focuser = () => void;

const composers = new Map<number, Focuser>();
let pending: { channelId: number; expiresAt: number } | null = null;

/** Ask for this conversation's message box to take the caret, now or as soon as it opens. */
export function requestComposerFocus(channelId: number): void {
  const focus = composers.get(channelId);
  if (focus) {
    pending = null;
    focus();
    return;
  }
  pending = { channelId, expiresAt: Date.now() + REQUEST_LIFETIME_MS };
}

/**
 * The message box on screen for a conversation; it takes the caret if a request
 * for that conversation is waiting. Returns the unregister function.
 */
export function registerComposer(channelId: number, focus: Focuser): () => void {
  composers.set(channelId, focus);
  if (pending?.channelId === channelId) {
    const fresh = pending.expiresAt >= Date.now();
    pending = null;
    if (fresh) focus();
  }
  return () => {
    if (composers.get(channelId) === focus) composers.delete(channelId);
  };
}
