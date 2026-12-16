import { electronAPI, type ElectronAPI } from "./electron.ts";

/**
 * OS-level notifications.
 *
 * Every entry point is defensive about the Notification API being missing or
 * throwing: it is unavailable in insecure contexts, can be disabled by policy,
 * and on some Linux desktops constructing one throws even after permission was
 * granted. None of that should be able to take down a message handler.
 */

export type NotificationPermissionState = "default" | "granted" | "denied" | "unsupported";

export function isDesktopNotificationSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function getNotificationPermission(): NotificationPermissionState {
  if (!isDesktopNotificationSupported()) return "unsupported";

  try {
    return Notification.permission as NotificationPermissionState;
  } catch {
    return "unsupported";
  }
}

let permissionRequest: Promise<NotificationPermissionState> | null = null;

/**
 * Ask for permission, at most once per page load.
 *
 * Concurrent callers share one prompt: several messages arriving together must
 * not stack several permission dialogs.
 */
export async function ensureNotificationPermission(): Promise<NotificationPermissionState> {
  const current = getNotificationPermission();
  if (current !== "default") return current;

  if (!permissionRequest) {
    permissionRequest = Notification.requestPermission()
      .then((result) => result as NotificationPermissionState)
      .catch(() => "denied" as NotificationPermissionState)
      .finally(() => {
        // allow a later attempt if the browser left it at "default"
        if (getNotificationPermission() === "default") permissionRequest = null;
      });
  }

  return permissionRequest;
}

/** True when the app is the focused window and actually on screen. */
export function isWindowFocused(): boolean {
  if (typeof document === "undefined") return false;
  if (document.visibilityState !== "visible") return false;

  // hasFocus is what distinguishes "visible behind another window" from "the
  // window the user is typing into"
  return typeof document.hasFocus === "function" ? document.hasFocus() : true;
}

// conversations shown on screen, with how many panes show each: the open one,
// and the second conversation of a split view, which is not the selected channel
const conversationsOnScreen = new Map<number, number>();

/** A pane showing this conversation; returns the function to call when it stops. */
export function showConversationOnScreen(channelId: number): () => void {
  conversationsOnScreen.set(channelId, (conversationsOnScreen.get(channelId) ?? 0) + 1);
  return () => {
    const count = (conversationsOnScreen.get(channelId) ?? 1) - 1;
    if (count > 0) conversationsOnScreen.set(channelId, count);
    else conversationsOnScreen.delete(channelId);
  };
}

/** The conversation is open in a pane, even while another window has focus. */
export function isConversationOpen(channelId: number, selectedChannelId: number | null): boolean {
  return channelId === selectedChannelId || conversationsOnScreen.has(channelId);
}

/**
 * True when the user is looking at this conversation right now: it is open,
 * here or in a split view, and the window has focus. A message arriving in it
 * needs no popup or sound - it is already on screen.
 */
export function isConversationInView(channelId: number, selectedChannelId: number | null): boolean {
  return isConversationOpen(channelId, selectedChannelId) && isWindowFocused();
}

export interface DesktopNotificationOptions {
  title: string;
  body?: string;
  icon?: string;
  /** replaces any earlier notification with the same tag rather than stacking */
  tag?: string;
  /** true keeps it on screen until dismissed, used for calls */
  requireInteraction?: boolean;
  onClick?: () => void;
}

/** a shown notification: the page's own, or one the Windows desktop app shows for it */
export interface DesktopNotification {
  close(): void;
  /** once it is gone: clicked, dismissed, closed or replaced */
  addEventListener(type: "close", listener: () => void): void;
}

type DesktopNotifier = Required<
  Pick<ElectronAPI, "showNotification" | "closeNotification" | "onNotificationClick" | "onNotificationClosed">
>;

/** the Windows desktop app's own notifications, where this page runs in one */
function desktopNotifier(): DesktopNotifier | null {
  const desktop = typeof window === "undefined" ? undefined : window.electronAPI;
  return desktop?.showNotification &&
    desktop.closeNotification &&
    desktop.onNotificationClick &&
    desktop.onNotificationClosed
    ? (desktop as DesktopNotifier)
    : null;
}

const ICON_SIZE = 96;

/** a picture as a small PNG, the only kind the desktop app takes; null when it cannot be had */
async function pictureAsPng(url: string | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return null;
    const picture = await createImageBitmap(await response.blob());
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = ICON_SIZE;
    // its middle square, as avatars are shown
    const side = Math.min(picture.width, picture.height);
    canvas
      .getContext("2d")
      ?.drawImage(
        picture,
        (picture.width - side) / 2,
        (picture.height - side) / 2,
        side,
        side,
        0,
        0,
        ICON_SIZE,
        ICON_SIZE,
      );
    picture.close();
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

// notifications the desktop app is showing for this page, by id
const desktopShown = new Map<string, { tag?: string; onClick?: () => void; closed: () => void }>();
let desktopListening = false;

/**
 * Electron closes a page's own Notification once its toast times out into the
 * Windows notification centre, so clicking it there afterwards did nothing.
 * The desktop app's notifications still answer that click, and the app brings
 * its window forward before telling the page.
 */
function showThroughDesktopApp(
  desktop: DesktopNotifier,
  { title, body, icon, tag, requireInteraction, onClick }: DesktopNotificationOptions,
): DesktopNotification {
  if (!desktopListening) {
    desktopListening = true;
    desktop.onNotificationClick((id) => {
      const shown = desktopShown.get(id);
      if (!shown) return;
      try {
        shown.onClick?.();
      } finally {
        shown.closed();
      }
    });
    desktop.onNotificationClosed((id) => desktopShown.get(id)?.closed());
  }

  // the app replaces one with the same tag itself, as a page's own notification is
  if (tag) desktopShown.forEach((shown) => shown.tag === tag && shown.closed());
  const id = crypto.randomUUID();
  const listeners = new Set<() => void>();
  desktopShown.set(id, {
    tag,
    onClick,
    closed: () => {
      if (desktopShown.delete(id)) listeners.forEach((listener) => listener());
    },
  });
  void pictureAsPng(icon).then((png) => {
    // not if it was closed or replaced while its picture loaded
    if (desktopShown.has(id)) desktop.showNotification({ id, title, body, icon: png, tag, requireInteraction });
  });

  return {
    close() {
      if (!desktopShown.has(id)) return;
      desktop.closeNotification(id);
      desktopShown.get(id)?.closed();
    },
    addEventListener(type, listener) {
      if (type === "close") listeners.add(listener);
    },
  };
}

/**
 * Show a notification, returning it so a caller (an unanswered call, say) can
 * close it later. Returns null whenever it could not be shown.
 */
export function showDesktopNotification(options: DesktopNotificationOptions): DesktopNotification | null {
  if (getNotificationPermission() !== "granted") return null;

  const desktop = desktopNotifier();
  if (desktop) return showThroughDesktopApp(desktop, options);

  const { title, body, icon, tag, requireInteraction, onClick } = options;
  try {
    // silent: the app plays its own sound at the user's notification volume,
    // which the system chime would otherwise double and ignore
    const notification = new Notification(title, { body, icon, tag, requireInteraction, silent: true });

    notification.onclick = () => {
      // Browser window.focus() cannot reliably restore a minimized Electron
      // window. Ask its main process to restore/show/focus before navigating.
      electronAPI.focusWindow();
      try {
        onClick?.();
      } finally {
        notification.close();
      }
    };

    return notification;
  } catch (error) {
    console.debug("failed to show desktop notification", error);
    return null;
  }
}
