import type { NativeImage, NotificationConstructorOptions } from "electron";

/**
 * Windows notifications shown by the main process for the page.
 *
 * A page's own `Notification` is closed by Electron once its toast times out
 * into the notification centre, so clicking it there afterwards reaches nothing.
 * Electron's activator still routes that click to a main-process notification,
 * but only while the object is alive, so each one is held here until it is
 * clicked, dismissed, closed by the page or replaced.
 */

/** what the page may ask for: checked here, as nothing else from it is trusted */
export interface NotificationRequest {
  id: string;
  title: string;
  body: string;
  /** a PNG the page drew from the author's picture, as a data URL */
  icon: string | null;
  /** replaces an earlier notification with the same tag, as a page's own does */
  tag: string | null;
  /** stays on screen until dismissed, used for calls */
  requireInteraction: boolean;
}

const ID = /^[A-Za-z0-9-]{1,64}$/;
const PNG_DATA_URL = "data:image/png;base64,";
// a 96px avatar is a few kilobytes; anything near this is not one
const MAX_ICON_LENGTH = 512 * 1024;

const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : null);

/** the request the page sent, or null for anything else */
export function parseNotificationRequest(value: unknown): NotificationRequest | null {
  if (!value || typeof value !== "object") return null;
  const fields = value as Record<string, unknown>;
  const id = fields.id;
  const title = text(fields.title, 256);
  if (typeof id !== "string" || !ID.test(id) || !title) return null;
  const icon = fields.icon;
  return {
    id,
    title,
    body: text(fields.body, 1024) ?? "",
    icon: typeof icon === "string" && icon.startsWith(PNG_DATA_URL) && icon.length <= MAX_ICON_LENGTH ? icon : null,
    tag: text(fields.tag, 128) || null,
    requireInteraction: fields.requireInteraction === true,
  };
}

/** the part of Electron's Notification used here */
export interface ShownNotification {
  show(): void;
  close(): void;
  on(event: "click", listener: () => void): unknown;
  on(event: "close", listener: (details?: { reason?: string }) => void): unknown;
}

export interface NotificationEvents {
  clicked(id: string): void;
  /** gone without a click: the user dismissed it, or the system took it away */
  closed(id: string): void;
}

export class DesktopNotifications {
  private readonly shown = new Map<string, { notification: ShownNotification; tag: string | null }>();

  constructor(
    private readonly create: (options: NotificationConstructorOptions) => ShownNotification,
    private readonly events: NotificationEvents,
    // dismissing one from the notification centre is never reported, so the oldest go first
    private readonly limit = 50,
  ) {}

  show(request: NotificationRequest, icon?: NativeImage) {
    this.close(request.id);
    if (request.tag) {
      for (const [id, entry] of this.shown) if (entry.tag === request.tag) this.close(id);
    }
    const notification = this.create({
      title: request.title,
      body: request.body,
      icon,
      // the app plays its own sound at the user's notification volume
      silent: true,
      timeoutType: request.requireInteraction ? "never" : "default",
    });
    this.shown.set(request.id, { notification, tag: request.tag });
    notification.on("click", () => {
      if (this.forget(request.id, notification)) this.events.clicked(request.id);
    });
    notification.on("close", (details) => {
      // timing out only moves it into the notification centre, where it can still be clicked
      if (details?.reason === "timedOut") return;
      if (this.forget(request.id, notification)) this.events.closed(request.id);
    });
    notification.show();
    for (const id of this.shown.keys()) {
      if (this.shown.size <= this.limit) break;
      this.close(id);
      this.events.closed(id);
    }
  }

  /** take it off screen and out of the notification centre; the page asked, so it is not told */
  close(id: string) {
    const entry = this.shown.get(id);
    if (!entry) return;
    this.shown.delete(id);
    entry.notification.close();
  }

  get size() {
    return this.shown.size;
  }

  /** whether this notification was still held, letting it go if so */
  private forget(id: string, notification: ShownNotification) {
    if (this.shown.get(id)?.notification !== notification) return false;
    this.shown.delete(id);
    return true;
  }
}
