/**
 * Plain helpers for the Fusion shell: which pages it has, what a dragged
 * conversation carries, and how the split view opens and sizes its panes.
 * Kept free of React so they can be tested on their own.
 */

import type { IChannel } from "@refract-chat/sdk";

/** the pages the shell moves between; a conversation is a channel or a direct message */
export type ShellPage = "home" | "friends" | "inbox" | "conversation";

/** Raised when something outside the shell opens a conversation, such as a notification. */
export const OPEN_CONVERSATION_EVENT = "refract:open-conversation";

// ==================== Split view ====================

/** the drag data type for a conversation dragged towards a split pane */
export const CONVERSATION_DRAG_TYPE = "application/x-refract-conversation";

/** What a dragged row stands for: a channel or direct message, or a friend with no conversation yet. */
export type ConversationDrag =
  | { kind: "channel"; channelId: number }
  | { kind: "user"; userId: number; userGuid: string };

export function encodeConversationDrag(drag: ConversationDrag): string {
  return JSON.stringify(drag);
}

export function decodeConversationDrag(text: string | null | undefined): ConversationDrag | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<{ kind: string; channelId: number; userId: number; userGuid: string }>;
    if (value?.kind === "channel" && Number.isSafeInteger(value.channelId) && value.channelId! > 0) {
      return { kind: "channel", channelId: value.channelId! };
    }
    if (
      value?.kind === "user" &&
      Number.isSafeInteger(value.userId) &&
      value.userId! > 0 &&
      typeof value.userGuid === "string"
    ) {
      return { kind: "user", userId: value.userId!, userGuid: value.userGuid };
    }
  } catch {
    // not ours
  }
  return null;
}

/** Start dragging a conversation, for a drop beside the open one. */
export function startConversationDrag(event: { dataTransfer: DataTransfer | null }, drag: ConversationDrag) {
  if (!event.dataTransfer) return;
  event.dataTransfer.setData(CONVERSATION_DRAG_TYPE, encodeConversationDrag(drag));
  event.dataTransfer.effectAllowed = "copy";
}

let splitHandler: ((channelId: number, known?: IChannel) => void) | null = null;

/** The shell takes requests to open a conversation beside the open one; null when it goes. */
export function setSplitHandler(handler: typeof splitHandler): () => void {
  splitHandler = handler;
  return () => {
    if (splitHandler === handler) splitHandler = null;
  };
}

/**
 * Open a conversation beside the one on screen, from a menu or a notification
 * rather than a drag. `known` is the channel itself, for one in a server whose
 * channels are not held.
 */
export function openInSplitView(channelId: number, known?: IChannel) {
  splitHandler?.(channelId, known);
}

/** Whether there is a shell on screen to open a conversation beside the open one. */
export function canOpenInSplitView(): boolean {
  return splitHandler !== null;
}

// ==================== The newest unread conversation, asked for from outside ====================

let latestUnreadHandler: (() => void) | null = null;
/** when the newest unread conversation was asked for with no shell to open it, or 0 */
let latestUnreadAskedAt = 0;
/** how long such a request waits for the shell: long enough for the app to finish starting */
const LATEST_UNREAD_WAIT_MS = 10_000;

/**
 * The shell opens its newest unread conversation when something outside it
 * asks, as the navigation dock's buttons do (lib/latestUnread); null when it
 * goes. A request made moments before the shell was up, while the app was
 * still starting, is answered now.
 */
export function setLatestUnreadHandler(handler: () => void): () => void {
  latestUnreadHandler = handler;
  const waited = latestUnreadAskedAt ? Date.now() - latestUnreadAskedAt : Infinity;
  latestUnreadAskedAt = 0;
  if (waited <= LATEST_UNREAD_WAIT_MS) handler();
  return () => {
    if (latestUnreadHandler === handler) latestUnreadHandler = null;
  };
}

/**
 * Open the newest unread conversation, from outside the shell: the desktop
 * app's local control does this for its notifications key. False when there is
 * no shell on screen yet, which then opens it if it arrives soon.
 */
export function openLatestUnread(): boolean {
  if (latestUnreadHandler) {
    latestUnreadHandler();
    return true;
  }
  latestUnreadAskedAt = Date.now();
  return false;
}

/** The narrowest either pane may be dragged to, in CSS pixels. */
export const MIN_SPLIT_PANE_WIDTH = 320;

/**
 * The share of the width the second pane takes, kept between the limits that
 * leave both panes usable. An area too narrow for two splits it evenly.
 */
export function clampSplitRatio(ratio: number, width: number, minPane = MIN_SPLIT_PANE_WIDTH): number {
  if (!Number.isFinite(ratio)) return 0.5;
  if (width < minPane * 2) return 0.5;
  const least = minPane / width;
  return Math.min(1 - least, Math.max(least, ratio));
}

/** what a top bar server pin carries while it is dragged to a new place */
export const TOP_BAR_SERVER_DRAG_TYPE = "application/x-refract-top-bar-server";

/** what a channel carries while it is dragged to a new place in the server's layout */
export const CHANNEL_ORDER_DRAG_TYPE = "application/x-refract-channel-order";

/** what a channel category carries while it is dragged, with its channels, to a new place */
export const CATEGORY_ORDER_DRAG_TYPE = "application/x-refract-category-order";

/**
 * The pinned order with `movedId` dropped beside `targetId`: before it, or
 * after it. Anything not in the list, or a drop on itself, leaves it as it was.
 */
export function moveBeside(ids: number[], movedId: number, targetId: number, after: boolean): number[] {
  if (movedId === targetId || !ids.includes(movedId) || !ids.includes(targetId)) return ids;
  const rest = ids.filter((id) => id !== movedId);
  const index = rest.indexOf(targetId) + (after ? 1 : 0);
  return [...rest.slice(0, index), movedId, ...rest.slice(index)];
}

/** The pinned order with `id` moved one place earlier (-1) or later (1), stopping at either end. */
export function moveBy(ids: number[], id: number, step: -1 | 1): number[] {
  const index = ids.indexOf(id);
  const target = index + step;
  if (index === -1 || target < 0 || target >= ids.length) return ids;
  const next = [...ids];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

// ==================== Back and forward ====================

/** Where the shell is: a page, or a conversation and the server it is in (none for a direct message). */
export interface ShellLocation {
  page: ShellPage;
  serverId: number | null;
  channelId: number | null;
}

/** the places visited, oldest first, and which of them is on screen */
export interface ShellHistory {
  entries: ShellLocation[];
  index: number;
}

/** how many places back the mouse's back button can reach */
export const SHELL_HISTORY_LIMIT = 50;

export function sameShellLocation(a: ShellLocation, b: ShellLocation): boolean {
  return a.page === b.page && a.serverId === b.serverId && a.channelId === b.channelId;
}

/**
 * The history once `location` is on screen. A server shown before its default
 * channel is picked gives way to that channel, so going back does not stop on
 * the moment between them. Anything else new drops what was ahead of it.
 */
export function visitShellLocation(history: ShellHistory, location: ShellLocation): ShellHistory {
  const current = history.entries[history.index];
  if (current && sameShellLocation(current, location)) return history;
  if (
    current?.page === "conversation" &&
    location.page === "conversation" &&
    current.channelId === null &&
    current.serverId === location.serverId
  ) {
    const entries = [...history.entries];
    entries[history.index] = location;
    return { entries, index: history.index };
  }
  const entries = [...history.entries.slice(0, history.index + 1), location].slice(-SHELL_HISTORY_LIMIT);
  return { entries, index: entries.length - 1 };
}

/** The nearest place `step` away that can still be opened, skipping servers left and the like; null if none. */
export function stepShellHistory(
  history: ShellHistory,
  step: -1 | 1,
  available: (location: ShellLocation) => boolean,
): number | null {
  for (let index = history.index + step; index >= 0 && index < history.entries.length; index += step) {
    if (available(history.entries[index])) return index;
  }
  return null;
}
