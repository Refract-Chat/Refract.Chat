import { displayInstanceDomain, type IMessage } from "@refract-chat/sdk";

type UnreadMessage = Pick<IMessage, "createdBy" | "mentionUserIds">;

/** Server events and missing authors do not share another message's author header. */
export function startsMessageGroup(message: IMessage, older: IMessage | undefined, gapMs: number): boolean {
  return (
    !older ||
    !!message.systemType ||
    !!older.systemType ||
    message.createdBy === null ||
    older.createdBy === null ||
    message.createdBy !== older.createdBy ||
    message.createdAt - older.createdAt > gapMs ||
    !!message.replyTo ||
    !!older.isFailed
  );
}

/**
 * Each run of a newest-first list, by the id of the message that opens it: that message and those
 * grouped under it, oldest first. `opens` says whether the message at an index opens a run. A run
 * that holds the same messages as it did in `known` keeps that list, so its header, which speaks
 * for all of them, doesn't render again when something else in the conversation changes.
 */
export function messageRuns<T extends { id: number }>(
  messages: readonly T[],
  opens: (index: number) => boolean,
  known?: ReadonlyMap<number, readonly T[]>,
): Map<number, readonly T[]> {
  const runs = new Map<number, readonly T[]>();
  let under: T[] = [];
  messages.forEach((message, index) => {
    if (!opens(index)) {
      under.push(message);
      return;
    }
    const run = [message, ...under.reverse()];
    const kept = known?.get(message.id);
    const same = kept?.length === run.length && kept.every((held, at) => held === run[at]);
    runs.set(message.id, same ? kept : run);
    under = [];
  });
  return runs;
}

/**
 * What a message that wasn't sent says under itself, and how. One our instance holds for a channel
 * on another that can't be reached names that instance, as it may wait for hours; given up on, it
 * says why. Each says what a tap or a hold on the message does. Nothing for one that is only on
 * its way: the header of its run says "Sending…" beside the time, once for all of them.
 */
export function messageSendStatus(
  message: Pick<IMessage, "isPending" | "isFailed" | "queued">,
): { tone: "sending" | "failed"; text: string } | null {
  const queued = message.queued;
  if (message.isFailed) {
    if (!queued) return { tone: "failed", text: "Not sent · tap to retry, hold to discard" };
    const reason = queued.message ? `Not sent: ${queued.message}` : "Not sent";
    // one sent without a nonce can't be found again to send it
    return {
      tone: "failed",
      text: `${reason} · ${queued.nonce ? "tap to retry, hold to discard" : "hold to discard"}`,
    };
  }
  if (!message.isPending || !queued) return null;
  return { tone: "sending", text: `Waiting for ${displayInstanceDomain(queued.domain)} · hold to cancel` };
}

/** A mentioned audience limits unread messages as well as their notifications. */
export function isUnreadMessageFor(message: UnreadMessage, userId: number): boolean {
  return (
    message.createdBy !== userId && (!Array.isArray(message.mentionUserIds) || message.mentionUserIds.includes(userId))
  );
}

/** Locate the unread boundary in a newest-first page, using the live badge's admission rule. */
export function firstUnreadMessageId(
  messages: readonly (UnreadMessage & Pick<IMessage, "id">)[],
  unreadCount: number,
  userId: number | null,
): number | null {
  if (unreadCount <= 0 || userId === null) return null;
  let remaining = unreadCount;
  for (const message of messages) {
    if (message.id <= 0 || !isUnreadMessageFor(message, userId)) continue;
    if (--remaining === 0) return message.id;
  }
  return null;
}
