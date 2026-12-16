import {
  PUSH_IDLE_MINUTE_CHOICES,
  PUSH_PREVIEW_CHOICES,
  PUSH_SERVER_MESSAGE_CHOICES,
  type IClientPreferences,
  type IPushIdleMinutes,
  type IPushPreview,
  type IPushServerMessages,
} from "./types/const.js";

export interface IPushPreferences {
  enabled: boolean;
  directMessages: boolean;
  serverMessages: IPushServerMessages;
  calls: boolean;
  /** Invitations to events, and reminders before the ones accepted start. */
  events: boolean;
  ringAllDevices: boolean;
  afterIdleMinutes: IPushIdleMinutes;
  /** Legacy preference, retained for older servers. DND always suppresses notifications. */
  duringDnd: boolean;
  preview: IPushPreview;
}

/**
 * Where an account starts: direct messages, mentions and calls reach the phone
 * once every other client has been idle for five minutes, and Do Not Disturb
 * holds them back.
 */
export const DEFAULT_PUSH_PREFERENCES: Readonly<IPushPreferences> = {
  enabled: true,
  directMessages: true,
  serverMessages: "mentions",
  calls: true,
  events: true,
  ringAllDevices: false,
  afterIdleMinutes: 5,
  duringDnd: false,
  preview: "full",
};

const oneOf = <T>(choices: readonly T[], value: unknown, fallback: T): T =>
  choices.includes(value as T) ? (value as T) : fallback;

const flag = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);

/** A user's push preferences with the defaults filled in. Unknown or mistyped values fall back to the default. */
export function resolvePushPreferences(preferences?: Partial<IClientPreferences> | null): IPushPreferences {
  const saved = preferences ?? {};
  const defaults = DEFAULT_PUSH_PREFERENCES;
  return {
    enabled: flag(saved.pushEnabled, defaults.enabled),
    directMessages: flag(saved.pushDirectMessages, defaults.directMessages),
    serverMessages: oneOf(PUSH_SERVER_MESSAGE_CHOICES, saved.pushServerMessages, defaults.serverMessages),
    calls: flag(saved.pushCalls, defaults.calls),
    events: flag(saved.pushEvents, defaults.events),
    ringAllDevices: flag(saved.pushRingAllDevices, defaults.ringAllDevices),
    afterIdleMinutes: oneOf(PUSH_IDLE_MINUTE_CHOICES, saved.pushAfterIdleMinutes, defaults.afterIdleMinutes),
    duringDnd: flag(saved.pushDuringDnd, defaults.duringDnd),
    preview: oneOf(PUSH_PREVIEW_CHOICES, saved.pushPreview, defaults.preview),
  };
}
