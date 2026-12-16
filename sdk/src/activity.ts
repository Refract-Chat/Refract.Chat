/**
 * How an activity's page and Refract talk: messages posted between the page,
 * running in a sandboxed frame, and the Refract window around it. This is
 * Refract's side of that contract, shared by the app (which frames the page)
 * and the instance (which relays what it sends).
 *
 * The page's side is backend/public/activities/refract-activity.js, which
 * every instance serves beside its packaged activities, so a page always
 * speaks the protocol that instance's app does; https://refract.chat/docs/extend/activities describes
 * the messages. This file uses no browser types, so it builds with the rest
 * of the SDK.
 */
import { MAX_ACTIVITY_MESSAGE_BYTES, type IActivity } from "./types/activity.js";

export const ACTIVITY_PROTOCOL = "refract-activity/1";

/**
 * The query parameter an activity's page is loaded with once an admin has
 * refreshed it, carrying the refresh's number. A new address is never in a
 * cache, so the page itself is the latest; refract-activity.js, seeing it,
 * checks the files the page loaded and loads the page again if any changed.
 */
export const ACTIVITY_REFRESH_PARAM = "refract-refresh";

/** the address an activity's frame loads: its own, until an admin refreshes it */
export function activityPageUrl(activity: Pick<IActivity, "url" | "revision">): string {
  if (!activity.revision) return activity.url;
  try {
    const url = new URL(activity.url);
    url.searchParams.set(ACTIVITY_REFRESH_PARAM, String(activity.revision));
    return url.href;
  } catch {
    return activity.url;
  }
}

/** someone in the activity, as the page is told about them */
export interface ActivityUser {
  id: number;
  name: string;
  avatarUrl: string | null;
}

/** what the page is told when it opens, and again if it asks with `ready` */
export interface ActivityInit {
  protocol: typeof ACTIVITY_PROTOCOL;
  type: "init";
  sessionId: string;
  channelId: number;
  /** the person using this copy */
  self: ActivityUser;
  /** everyone with it open, this person included, in the order they joined */
  participants: ActivityUser[];
  theme: "dark" | "light";
}

/**
 * The key or mouse button this person talks with, for the page to pass back:
 * what is pressed in a frame never reaches Refract. A key that types
 * (`ignoreInText`) does not count while they type in the page's text boxes.
 */
export type ActivityPushToTalkBinding =
  { kind: "key"; code: string; ignoreInText: boolean } | { kind: "mouse"; button: number };

/** Refract to the page */
export type ActivityHostMessage =
  | ActivityInit
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "participants"; participants: ActivityUser[] }
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "message"; from: number; data: unknown }
  /** the answer to a page's broadcast that carried an `id`: done, or why not */
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "result"; id: number; error?: string }
  /** the page's frame went full screen, or came out of it (by the page's asking, or Esc) */
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "fullscreen"; on: boolean }
  /** push to talk to watch for while the page has the keyboard; null when it is off */
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "pushToTalk"; binding: ActivityPushToTalkBinding | null };

/** the page to Refract */
export type ActivityFrameMessage =
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "ready" }
  /** to everyone else with it open, or only `to`; with an `id`, Refract answers with a `result` */
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "broadcast"; data: unknown; to?: number[]; id?: number }
  /** this person is done with it; the others carry on */
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "close" }
  /**
   * put the page's frame full screen, or take it out. Refract does it, as a
   * sandboxed frame can't reliably do it itself; only from a click or key press.
   */
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "fullscreen"; on: boolean }
  /**
   * the push to talk key or button went down or up in the page. Refract only
   * takes a press while the frame has the keyboard, and a release at any time.
   */
  | { protocol: typeof ACTIVITY_PROTOCOL; type: "pushToTalk"; pressed: boolean };

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const userIds = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((id) => Number.isSafeInteger(id) && id > 0);

/** whether a posted message is one of a page's, well formed; anything else is ignored */
export function isActivityFrameMessage(value: unknown): value is ActivityFrameMessage {
  if (!record(value) || value.protocol !== ACTIVITY_PROTOCOL) return false;
  switch (value.type) {
    case "ready":
    case "close":
      return true;
    case "fullscreen":
      return typeof value.on === "boolean";
    case "pushToTalk":
      return typeof value.pressed === "boolean";
    case "broadcast":
      return (
        "data" in value &&
        (value.to === undefined || userIds(value.to)) &&
        (value.id === undefined || Number.isSafeInteger(value.id))
      );
    default:
      return false;
  }
}

/** the size of `data` as it travels, in bytes; Infinity for what cannot travel */
export function activityMessageSize(data: unknown): number {
  try {
    const json = JSON.stringify(data);
    return json === undefined ? Infinity : new TextEncoder().encode(json).length;
  } catch {
    return Infinity;
  }
}

/** whether `data` can be relayed: JSON, and no larger than MAX_ACTIVITY_MESSAGE_BYTES */
export function canSendActivityMessage(data: unknown): boolean {
  return activityMessageSize(data) <= MAX_ACTIVITY_MESSAGE_BYTES;
}
