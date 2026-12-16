import type { IMessage } from "./types/api.base.js";
import type { IQueuedMessage, IQueuedMessageUpdate } from "./types/federation.js";

/**
 * Rows for messages a person's instance holds for a channel on another
 * instance that can't be reached (see IQueuedMessage), as every client keeps
 * them in a channel's list of messages.
 *
 * A held message is in no channel yet, so it has no id of its own: a client
 * shows it as one of its rows for messages still being sent (a negative id),
 * marked `queued`. It is found again by the name it will have once sent
 * (`guid`), or by the nonce it was sent with, which is all a row knows of it
 * before the server has answered the request that sent it.
 *
 * These change a list without putting it in order: each client keeps its own.
 */

/** The row a client shows for a held message; `existing` is the row it already shows for it, when it has one. */
export type QueuedRow = (queued: IQueuedMessage, existing?: IMessage) => IMessage;

/** What a row for a held message says of it, whatever else a client shows on its rows. */
export function queuedMessageRow(queued: IQueuedMessage, id: number, createdBy: number): IMessage {
  return {
    id,
    guid: queued.guid,
    channelId: queued.channelId,
    createdBy,
    content: queued.content,
    createdAt: queued.queuedAt,
    updatedAt: queued.queuedAt,
    replyToMessageId: queued.replyToMessageId,
    isUrgent: queued.isUrgent,
    isPending: queued.state === "queued",
    isFailed: queued.state === "failed",
    nonce: queued.nonce ?? undefined,
    queued,
  } as IMessage;
}

/** Whether a row still being sent is the one the server speaks of. */
export function isQueuedRowOf(item: IMessage, held: Pick<IQueuedMessage, "guid" | "nonce">): boolean {
  return item.id < 0 && (item.guid === held.guid || (!!held.nonce && item.nonce === held.nonce));
}

/**
 * A list with what the instance holds for its channel as that now stands, as
 * a page of the channel's latest messages says (`queued`): a row for each
 * message it holds, and none for one it no longer does (it was sent, and is
 * in the list as itself, or was discarded). Rows for messages still on their
 * way to the person's own server are left as they are.
 */
export function foldQueuedMessages(
  items: IMessage[],
  queued: readonly IQueuedMessage[] | undefined,
  row: QueuedRow,
): IMessage[] {
  if (!queued?.length && !items.some((item) => item.queued)) return items;
  const held = new Map((queued ?? []).map((entry) => [entry.guid, entry]));
  const sent = new Set(items.filter((item) => item.id > 0).map((item) => item.guid));
  const shown = new Set<string>();
  const next: IMessage[] = [];
  for (const item of items) {
    if (item.id > 0 || !item.queued) {
      next.push(item);
      continue;
    }
    const entry = held.get(item.guid);
    if (!entry || sent.has(item.guid)) continue;
    shown.add(entry.guid);
    next.push(row(entry, item));
  }
  for (const entry of queued ?? []) {
    if (shown.has(entry.guid) || sent.has(entry.guid)) continue;
    // the row that asked for it becomes this one when the server answers it
    if (next.some((item) => !item.queued && isQueuedRowOf(item, entry))) continue;
    next.push(row(entry));
  }
  return next;
}

/**
 * The instance holds this message now, or gave up on it: its row says so, and
 * is made if there is none. `sentAs` is the id of the row that sent it, when
 * this is the answer to that request.
 */
export function withQueuedMessage(
  items: IMessage[],
  queued: IQueuedMessage,
  row: QueuedRow,
  sentAs?: number,
): IMessage[] {
  const isRow = (item: IMessage) => (sentAs !== undefined && item.id === sentAs) || isQueuedRowOf(item, queued);
  // it has been sent since, and is here as the message it became
  if (items.some((item) => item.id > 0 && item.guid === queued.guid)) return items.filter((item) => !isRow(item));
  const index = items.findIndex(isRow);
  if (index === -1) return [...items, row(queued)];
  return items.map((item, at) => (at === index ? row(queued, item) : item));
}

/**
 * What the instance told its writer's devices of a held message
 * (`FEDERATION_QUEUED_MESSAGE_UPDATED`): queued or given up on, its row says
 * so; sent, the message it became takes its row's place; discarded, its row
 * goes.
 */
export function withQueuedMessageUpdate(items: IMessage[], update: IQueuedMessageUpdate, row: QueuedRow): IMessage[] {
  if (update.state === "queued" || update.state === "failed") {
    return update.queued ? withQueuedMessage(items, update.queued, row) : items;
  }
  if (!items.some((item) => isQueuedRowOf(item, update))) return items;
  const message = update.state === "sent" ? update.message : undefined;
  // unless it is here already, as when the channel's own event about it came first
  if (!message || items.some((item) => item.id === message.id)) {
    return items.filter((item) => !isQueuedRowOf(item, update));
  }
  return items.map((item) => (isQueuedRowOf(item, update) ? message : item));
}
