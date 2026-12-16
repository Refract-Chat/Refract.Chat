/**
 * The floating player: the screen share you were watching, kept playing in a
 * small window you can drag around once you leave the call's page.
 */
import { ShownStreams } from "./streamViewers.ts";

/** The screen share this viewer has spotlighted on a call's stage. */
export interface WatchedStream {
  /** livekit identity of the person sharing */
  identity: string;
  /** the call it is in, to go back to */
  channelId: number;
  /**
   * The share itself. Sharing again publishes a new track, so a stream that
   * ended while the viewer was elsewhere does not pop up when it restarts.
   */
  trackSid: string;
}

const sameStream = (a: WatchedStream | null, b: WatchedStream | null) =>
  a === b || (!!a && !!b && a.identity === b.identity && a.channelId === b.channelId && a.trackSid === b.trackSid);

/**
 * Held outside React because the stage that sets it unmounts exactly when the
 * player needs it. The methods are bound, for useSyncExternalStore.
 */
export class WatchedStreamStore {
  private current: WatchedStream | null = null;
  private listeners = new Set<() => void>();

  get = (): WatchedStream | null => this.current;

  set = (next: WatchedStream | null) => {
    if (sameStream(this.current, next)) return;
    this.current = next;
    for (const listener of this.listeners) listener();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

export const watchedStream = new WatchedStreamStore();

/** Explicit in-app PiP keeps the stream subscribed while its stage shows a return button. */
export const streamPictureInPicture = new WatchedStreamStore();

/** The broadcaster's preview never replaces a stream they are watching. */
export const localStreamPictureInPicture = new WatchedStreamStore();

/** Mounted call media views, keyed by channel ID; includes compact and split panes. */
export const callStreamViews = new ShownStreams();

/** A PiP close also removes that window from a still-mounted multi-stream stage. */
export const STOP_FLOATING_STREAM_EVENT = "refract:stop-floating-stream";

/**
 * Where the player sits, as its distance from the window's right and bottom
 * edges in CSS pixels. It starts in the bottom right corner, and measuring
 * from there keeps it in that corner as the window is resized.
 */
export interface FloatingOffset {
  right: number;
  bottom: number;
}

/** the gap kept between the player and the window's edges */
export const FLOATING_MARGIN = 16;

/** the bottom right corner, just above the message composer so its buttons stay in reach */
export const DEFAULT_FLOATING_OFFSET: FloatingOffset = { right: FLOATING_MARGIN, bottom: 96 };

export interface Size {
  width: number;
  height: number;
}

/** A resizable 16:9 PiP must remain usable without extending beyond its viewport. */
export function clampFloatingWidth(width: number, viewport: Size): number {
  const maximum = Math.max(
    1,
    Math.min(720, viewport.width - FLOATING_MARGIN * 2, ((viewport.height - FLOATING_MARGIN * 2) * 16) / 9),
  );
  const minimum = Math.min(240, maximum);
  return Math.min(maximum, Math.max(minimum, Number.isFinite(width) ? width : 352));
}

/** Keep the whole player inside the window; one too big for it keeps its bottom right corner in view. */
export function clampFloatingOffset(offset: FloatingOffset, player: Size, viewport: Size): FloatingOffset {
  const clamp = (value: number, room: number) => Math.max(FLOATING_MARGIN, Math.min(value, room - FLOATING_MARGIN));
  return {
    right: clamp(offset.right, viewport.width - player.width),
    bottom: clamp(offset.bottom, viewport.height - player.height),
  };
}

// ==================== Docking onto the call bar ====================

/** A box in window coordinates, as getBoundingClientRect gives one. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** how near the call bar a dragged player has to be let go to dock onto it */
export const DOCK_SNAP_DISTANCE = 72;
/** the space between a docked player and the bar beneath it */
export const DOCK_GAP = 8;

/**
 * Whether a player let go here docks onto the call bar: its bottom edge near
 * the bar's top, and its middle over the bar or close beside it.
 */
export function isNearDock(player: Rect, bar: Rect, distance = DOCK_SNAP_DISTANCE): boolean {
  const bottom = player.top + player.height;
  const middle = player.left + player.width / 2;
  return (
    Math.abs(bottom - bar.top) <= distance && middle >= bar.left - distance && middle <= bar.left + bar.width + distance
  );
}

/** Where a docked player sits: on top of the bar, as wide as it, inside the window. */
export function dockedPlayerBox(bar: Rect, viewport: Size): { left: number; bottom: number; width: number } {
  const viewportWidth = Number.isFinite(viewport.width) ? Math.max(1, viewport.width) : 1;
  const viewportHeight = Number.isFinite(viewport.height) ? Math.max(1, viewport.height) : 1;
  // The dock follows the call bar's own margins, which can be narrower than
  // the free-floating player's. Keep the usual inset only for invalid or
  // offscreen anchors, and shrink it when the whole viewport is tiny.
  const horizontalMargin = Math.min(FLOATING_MARGIN, (viewportWidth - 1) / 2);
  const verticalMargin = Math.min(FLOATING_MARGIN, (viewportHeight - 9 / 16) / 2);
  const anchorWidth = Number.isFinite(bar.width) ? Math.max(1, bar.width) : 1;
  const anchorLeft = Number.isFinite(bar.left) ? bar.left : horizontalMargin;
  const fitsHorizontally =
    Number.isFinite(bar.left) && bar.width > 0 && anchorLeft >= 0 && anchorLeft + anchorWidth <= viewportWidth;
  const requestedBottom = Number.isFinite(bar.top) ? bar.top - DOCK_GAP : viewportHeight - verticalMargin;
  const bottomEdge = Math.max(verticalMargin + 9 / 16, Math.min(requestedBottom, viewportHeight - verticalMargin));
  const width = Math.min(
    anchorWidth,
    fitsHorizontally ? viewportWidth : viewportWidth - horizontalMargin * 2,
    ((bottomEdge - verticalMargin) * 16) / 9,
  );
  const left = fitsHorizontally
    ? anchorLeft
    : Math.max(horizontalMargin, Math.min(anchorLeft, viewportWidth - width - horizontalMargin));
  return { left, bottom: viewportHeight - bottomEdge, width };
}

/**
 * The voice call panel's place on screen, which the player docks onto, and
 * whether a player is being held over it. The panel only offers itself while
 * the instance has stream docking on; without it, the player floats as it
 * always has.
 */
export class CallBarAnchorStore {
  private state: { rect: Rect | null; hover: boolean } = { rect: null, hover: false };
  private listeners = new Set<() => void>();

  get = () => this.state;

  setRect = (rect: Rect | null) => {
    const current = this.state.rect;
    if (
      current === rect ||
      (current &&
        rect &&
        current.left === rect.left &&
        current.top === rect.top &&
        current.width === rect.width &&
        current.height === rect.height)
    )
      return;
    this.state = { rect, hover: rect ? this.state.hover : false };
    this.emit();
  };

  setHover = (hover: boolean) => {
    if (this.state.hover === hover) return;
    this.state = { ...this.state, hover };
    this.emit();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit() {
    for (const listener of this.listeners) listener();
  }
}

export const callBarAnchor = new CallBarAnchorStore();

/**
 * A stream's player while it is docked on the call bar. The activity's mini
 * window docks on top of it, so both fit above the bar at once.
 */
export const dockedStreamAnchor = new CallBarAnchorStore();

/** What a window docks onto: a stream docked there already, or the bar itself. */
export function dockAnchor(stream: Rect | null, bar: Rect | null): Rect | null {
  return bar ? (stream ?? bar) : null;
}

/** The box a docked player takes up, in window coordinates, for one docked above it. */
export function dockedPlayerRect(bar: Rect, viewport: Size): Rect {
  const box = dockedPlayerBox(bar, viewport);
  const height = (box.width * 9) / 16;
  return { left: box.left, top: viewport.height - box.bottom - height, width: box.width, height };
}

/** A position saved earlier, or the default corner for anything else. */
export function parseFloatingOffset(stored: string | null): FloatingOffset {
  try {
    const parsed = JSON.parse(stored ?? "null") as Partial<FloatingOffset> | null;
    if (parsed && Number.isFinite(parsed.right) && Number.isFinite(parsed.bottom)) {
      return { right: parsed.right!, bottom: parsed.bottom! };
    }
  } catch {
    // an unreadable position is as good as none
  }
  return DEFAULT_FLOATING_OFFSET;
}
