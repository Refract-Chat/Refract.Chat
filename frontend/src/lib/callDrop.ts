/**
 * Dropping a call's floating window on a conversation opens the call beside
 * it, in split view. These are the call panel and the stream and activity
 * mini windows. They move with the pointer rather than the browser's drag
 * and drop, so each one reports where the pointer is. While one is held,
 * every conversation pane offers a target, and letting go over a target
 * hands the drop to the shell.
 *
 * Plain state without React, so the windows outside the shell and the panes
 * inside it share one copy.
 */
import type { CallContentTarget } from "./callContentFocus.ts";

/** What a floating window carries: its call, what to show large there, and what to call it. */
export interface CallDrag {
  channelId: number;
  /** shown large once the call is open; null shows the call as it was */
  content: CallContentTarget | null;
  /** what is being dropped, for the target's words: "Alice's stream", "Chess", "the call" */
  label: string;
}

/** A conversation that can take the call beside it, and the target it shows while a window is held. */
export interface CallDropZone {
  channelId: number;
  /** the conversation's server; null for a direct message */
  serverId: number | null;
  element: { getBoundingClientRect(): { left: number; top: number; width: number; height: number } };
}

export interface CallDropState {
  /** the window being held, if any */
  drag: CallDrag | null;
  /** the target under the pointer, if any */
  over: CallDropZone | null;
}

const IDLE: CallDropState = { drag: null, over: null };

export class CallDropStore {
  private state: CallDropState = IDLE;
  private zones: CallDropZone[] = [];
  private listeners = new Set<() => void>();
  private handler: ((zone: CallDropZone, drag: CallDrag) => boolean) | null = null;

  get = (): CallDropState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** A pane offers its target while a window is held. Returns how to take it back. */
  register = (zone: CallDropZone): (() => void) => {
    this.zones.push(zone);
    return () => {
      this.zones = this.zones.filter((item) => item !== zone);
      if (this.state.over === zone) this.set({ ...this.state, over: null });
    };
  };

  /**
   * The shell opens a call beside the conversation dropped on, and says
   * whether it did; null when the shell goes.
   */
  setHandler = (handler: (zone: CallDropZone, drag: CallDrag) => boolean): (() => void) => {
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = null;
    };
  };

  /** A window is being moved, with the pointer at (x, y). */
  move = (drag: CallDrag, x: number, y: number) => {
    const over = this.zoneAt(x, y);
    if (this.state.drag !== drag || this.state.over !== over) this.set({ drag, over });
  };

  /**
   * Let go at (x, y). True if that was over a conversation's target and the
   * shell opened the call beside it; the window then goes back where it was.
   */
  drop = (x: number, y: number): boolean => {
    const { drag } = this.state;
    const zone = drag ? this.zoneAt(x, y) : null;
    this.cancel();
    return !!drag && !!zone && !!this.handler && this.handler(zone, drag);
  };

  /** The window was let go elsewhere, or the drag was cancelled. */
  cancel = () => {
    if (this.state !== IDLE) this.set(IDLE);
  };

  /** the target under the point; a later one, drawn above, wins */
  private zoneAt(x: number, y: number): CallDropZone | null {
    for (let index = this.zones.length - 1; index >= 0; index--) {
      const zone = this.zones[index];
      const box = zone.element.getBoundingClientRect();
      if (x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height) return zone;
    }
    return null;
  }

  private set(next: CallDropState) {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

export const callDrop = new CallDropStore();
