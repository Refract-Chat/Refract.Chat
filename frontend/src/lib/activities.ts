import type { IActivitySession } from "@refract-chat/sdk";

import { instanceWebUrl } from "./federationInstances.ts";

/**
 * The activity open in each call this client has looked at, shared by every
 * view of the call: the stage, the call panel's launcher, a split view. Kept
 * current by useActivitySession from the API and the socket.
 */
const sessions = new Map<number, IActivitySession | null>();
type SessionChange = {
  channelId: number;
  previous: IActivitySession | null;
  session: IActivitySession | null;
  source: "event" | "snapshot";
};
const listeners = new Set<(change: SessionChange) => void>();

export const activitySessions = {
  has(channelId: number): boolean {
    return sessions.has(channelId);
  },
  get(channelId: number | null | undefined): IActivitySession | null {
    return channelId == null ? null : (sessions.get(channelId) ?? null);
  },
  set(channelId: number, session: IActivitySession | null, source: SessionChange["source"] = "event") {
    if (sessions.get(channelId) === session) return;
    const previous = sessions.get(channelId) ?? null;
    sessions.set(channelId, session);
    listeners.forEach((listener) => listener({ channelId, previous, session, source }));
  },
  subscribe(listener: (change: SessionChange) => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/**
 * Where a call's stage wants the activity's page: the empty box in its tile.
 *
 * The page is not the stage's. The stage unmounts whenever its call is off
 * screen, and a frame removed from the document loses its page. So one frame,
 * ActivityHost's, lasts for as long as this person has the activity open; it
 * is moved into this box, intact, while a stage offers one (or laid over it,
 * where the browser can't move it intact). Without one, it is a mini window
 * that goes back to the call.
 */
export interface ActivitySlot {
  sessionId: string;
  element: HTMLElement;
  /** shown on the stage; a slot waiting out of sight keeps the page running unseen */
  visible: boolean;
  /** the stage's full screen, which the page shares while it is there */
  fullscreen: { isFullscreen: boolean; onChange: (on: boolean) => void };
}

/**
 * The slots offered, by whoever offered them. The latest is the one used: a
 * stage mounting as another unmounts takes the page over without a gap.
 */
export class ActivitySlotStore {
  private slots = new Map<object, ActivitySlot>();
  private current: ActivitySlot | null = null;
  private overlayElement: HTMLElement | null = null;
  private listeners = new Set<() => void>();

  get = (): ActivitySlot | null => this.current;

  /** offer a slot, or change the one `owner` offered; `null` takes it back */
  offer = (owner: object, slot: ActivitySlot | null) => {
    if (slot) this.slots.set(owner, slot);
    else this.slots.delete(owner);
    const next = [...this.slots.values()].at(-1) ?? null;
    if (next === this.current) return;
    this.current = next;
    this.emit();
  };

  /**
   * A layer above the page, for stage controls drawn over it. In full screen
   * the page is in the browser's top layer, above everything in the stage,
   * so anything the stage lays over it goes here instead.
   */
  overlay = (): HTMLElement | null => this.overlayElement;

  setOverlay = (element: HTMLElement | null) => {
    if (element === this.overlayElement) return;
    this.overlayElement = element;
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

export const activitySlots = new ActivitySlotStore();

/** what every activity's frame may do: scripts, forms and pointer lock (for games), and popups, which open in the browser */
const SANDBOX = "allow-scripts allow-forms allow-pointer-lock allow-popups";
/**
 * Features delegated to activity frames. Clipboard reads remain subject to the
 * browser's permission and user-activation requirements. No camera, microphone,
 * location or full screen: a page asks Refract for full screen (ActivityFrame).
 */
export const ACTIVITY_PERMISSIONS = "autoplay; clipboard-read; clipboard-write";

/** how to frame an activity's page: its sandbox, and the origin its messages come from and go to */
export interface ActivityFrameTarget {
  sandbox: string;
  /** "null" for a page in an opaque origin */
  origin: string;
}

/**
 * How to frame an activity's page, or null for one that must not be framed.
 *
 * - One packaged with Refract is on the app's own site (`appUrl`: the page's
 *   own origin, or the instance the desktop app talks to), under
 *   /activities/. With its own origin's rights it would have the app's, so
 *   it runs without them, in an opaque origin: no storage, and its messages
 *   come from "null".
 * - Anything else over http(s) runs with its own origin's rights (its
 *   storage, its server), which are never the app's.
 * - Anything else on the app's own site could be the app itself: never framed.
 *
 * In a call another instance hosts (`hostedBy`, its domain), that instance's
 * site is treated as the app's own is: what it packages is served to run in
 * an opaque origin wherever it is framed, and nothing else of its site, which
 * could be its app, is framed at all.
 */
export function activityFrame(url: string, appUrl: string, hostedBy?: string | null): ActivityFrameTarget | null {
  let page: URL;
  try {
    page = new URL(url);
  } catch {
    return null;
  }
  const originOf = (address: string | null | undefined) => {
    try {
      return address ? new URL(address).origin : null;
    } catch {
      return null;
    }
  };
  const instanceSites = [originOf(appUrl), originOf(hostedBy ? instanceWebUrl(hostedBy) : null)];
  if (page.protocol !== "https:" && page.protocol !== "http:") return null;
  if (!instanceSites.includes(page.origin)) return { sandbox: `${SANDBOX} allow-same-origin`, origin: page.origin };
  return page.pathname.startsWith("/activities/") ? { sandbox: SANDBOX, origin: "null" } : null;
}

/** an address the page can load from its own origin: relative media links are made absolute */
export function absoluteUrl(url: string | null | undefined, base = globalThis.location?.href): string | null {
  if (!url) return null;
  try {
    return new URL(url, base).href;
  } catch {
    return null;
  }
}
