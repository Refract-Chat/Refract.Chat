import type { IApiResponse } from "./api.response.js";

export type PushPlatform = "android" | "ios";

export type ApnsEnvironment = "sandbox" | "production";

/** Native FCM (Android) or APNs (iOS) token, never an Expo push-service token. */
export interface IPushDeviceRegistration {
  deviceId: string;
  platform: PushPlatform;
  token: string;
  /** Package/bundle id: development and release apps have different credentials. */
  applicationId: string;
  /**
   * This sign-in's secret, 32 random bytes in base64url, made on the device.
   * Every push to the device is encrypted with it, so the relay and Google or
   * Apple only ever carry ciphertext.
   */
  encryptionKey: string;
  /** What the device list calls it, like "Pixel 8". */
  name?: string | null;
  /** iOS: which APNs environment the signed build's entitlement uses. */
  apnsEnvironment?: ApnsEnvironment;
}

/** Registration metadata returned to the owner; tokens and keys stay out of device lists. */
export interface IPushDevice {
  deviceId: string;
  platform: PushPlatform;
  applicationId: string;
  name: string | null;
  /** Switched off, the device gets no pushes; registering again keeps it off. */
  enabled: boolean;
  /** When the device last registered, which it does each time the app is opened. */
  updatedAt: string;
}

export interface IPushDeviceUpdate {
  enabled: boolean;
}

export interface IPushDeviceResponse extends IApiResponse {
  device: IPushDevice;
}

export interface IPushDevicesResponse extends IApiResponse {
  devices: IPushDevice[];
}

/** A test push's outcome. Accepted means Google or Apple took it, not that the phone showed it. */
export interface IPushDeviceTestResponse extends IApiResponse {
  accepted: boolean;
  /** The relay's or provider's error code when it was not accepted. */
  failure: string | null;
}

export const PushCategory = {
  MESSAGE: "refract.message",
  MENTION: "refract.mention",
  INCOMING_CALL: "refract.incoming_call",
  /** An invitation to an event, answered from the notification. */
  EVENT_INVITATION: "refract.event_invitation",
  /** An event about to start, while it can still be put off until five minutes before. */
  EVENT_REMINDER: "refract.event_reminder",
  /** The same within five minutes of the start, with nothing left to snooze to. */
  EVENT_REMINDER_FINAL: "refract.event_reminder_final",
} as const;

export const PushChannel = {
  MESSAGES: "refract.messages",
  MENTIONS: "refract.mentions",
  CALLS: "refract.calls",
  EVENTS: "refract.events",
} as const;

/** Match the frontend's message chime and incoming-call ringtone. Android channels keep the sound they were created with. */
export const PushSound = {
  MESSAGE: "danger.wav",
  MENTION: "danger.wav",
  INCOMING_CALL: "call.wav",
  EVENT: "danger.wav",
} as const;

/**
 * The buttons on a notification. Replying, declining a call, answering an
 * invitation and snoozing or dismissing a reminder run without opening the app.
 */
export const PushAction = {
  OPEN: "open",
  REPLY: "reply",
  ANSWER: "answer",
  DECLINE: "decline",
  EVENT_ACCEPT: "event_accept",
  EVENT_TENTATIVE: "event_tentative",
  EVENT_DECLINE: "event_decline",
  REMINDER_SNOOZE: "reminder_snooze",
  REMINDER_DISMISS: "reminder_dismiss",
} as const;

export type PushPayloadType = "message" | "mention" | "incoming_call" | "event_invitation" | "event_reminder" | "test";

/** Every kind of push, for checking one that arrives. */
export const PUSH_PAYLOAD_TYPES: readonly PushPayloadType[] = [
  "message",
  "mention",
  "incoming_call",
  "event_invitation",
  "event_reminder",
  "test",
];

/** Public sender details for native communication notifications; absent when previews hide identity. */
export interface IPushSender {
  id: number;
  name: string;
  /** Public HTTPS image, preferably a still poster. Never carries a session token. */
  avatarUrl?: string;
}

/**
 * What the backend encrypts for one device. Only that device can read it: the
 * phone builds the visible notification from it, so the relay, Google and
 * Apple never see who it is for, who sent it or what it says.
 */
export interface IPushPayload {
  v: 1;
  type: PushPayloadType;
  /** The instance's origin, checked against the session the phone is signed in to. */
  instanceUrl: string;
  userId: number;
  /** Absent on a test push, and on a push about an event, which names the event instead. */
  channelId?: number;
  /** null or absent for a direct message or group chat. */
  serverId?: number | null;
  messageId?: number;
  /** The calendar event an invitation or reminder is about: with `serverId`, where a tap leads. */
  eventId?: number;
  /** The invitation its accept, tentative and decline buttons answer. */
  invitationId?: number;
  /** The reminder its snooze and dismiss buttons act on. */
  reminderId?: number;
  /** A reminder that can still be put off until five minutes before the start. */
  canSnooze?: boolean;
  /**
   * When the event starts, for the phone to write in its own timezone and
   * language. Absent when the recipient's preview setting hides such details.
   */
  startsAt?: string;
  /** The event lasts all day: `startsAt` is then a calendar date, not a moment. */
  allDay?: boolean;
  title: string;
  body: string;
  /** Records the preview used so native rollups can discard history when privacy changes. */
  preview?: "full" | "sender" | "none";
  /** Only person-authored messages/mentions whose preview permits identifying the sender. */
  sender?: IPushSender;
  /** Group or server-channel label; absent for one-to-one chats and hidden previews. */
  conversationTitle?: string;
  /** When the backend built it (epoch ms), so a call that arrives late shows as missed rather than ringing. */
  sentAt: number;
}

/** The routing fields a shown notification keeps as its data, for taps and actions. */
export type IPushRoute = Omit<IPushPayload, "v" | "title" | "body" | "sender" | "conversationTitle">;

/** Field names in a delivered FCM data message or APNs payload. */
export const PUSH_DELIVERY_FIELDS = {
  /** The device's ciphertext. */
  payload: "payload",
  /** The sending instance's host, stamped by the relay from its verified credential. */
  instance: "instance",
} as const;

/** JWT authorization is accompanied by proof of possession of the registered backend identity key. */
export const PUSH_RELAY_HEADERS = {
  instance: "refract-instance",
  timestamp: "refract-push-timestamp",
  nonce: "refract-push-nonce",
  signature: "refract-push-signature",
} as const;

/** Published even when federation is disabled; contains only the public identity key. */
export const PUSH_RELAY_WELL_KNOWN_PATH = "/.well-known/refract-push.json";

export interface IPushRelayRegistrationRequest {
  id: string;
  instance: string;
  publicKey: string;
}

export interface IPushRelayCredential {
  token: string;
  tokenId: string;
  instance: string;
  issuer: string;
  expiresAt: string;
  requestsPerMinute: number;
  devicesPerMinute: number;
}

export interface IPushRelayRegistration {
  id: string;
  instance: string;
  keyFingerprint: string;
  status: "pending" | "approved" | "active" | "denied" | "expired" | "revoked";
  createdAt: string;
  decidedAt: string | null;
  reason: string | null;
  tokenId: string | null;
  expiresAt: string | null;
  requestsPerMinute: number | null;
  devicesPerMinute: number | null;
}

export interface IPushRelayRegistrationResponse extends IApiResponse {
  registration: IPushRelayRegistration;
  /** Only returned by the signed claim endpoint, until the backend acknowledges durable storage. */
  credential?: IPushRelayCredential;
}

/** Administrator-visible state. Credentials never leave the backend through its admin API. */
export interface IInstancePushRelayResponse extends IApiResponse {
  relayUrl: string;
  instance: string;
  keyFingerprint: string;
  credentialConfigured: boolean;
  credentialExpiresAt: string | null;
  registration: IPushRelayRegistration | null;
}

/** Where the relay delivers a push. */
export interface IPushRelayTarget {
  deviceId: string;
  platform: PushPlatform;
  applicationId: string;
  token: string;
  /** Match the signed iOS app's entitlement; defaults to the relay's configured environment. */
  apnsEnvironment?: ApnsEnvironment;
}

/** One device's push: where it goes, and ciphertext only that device can open. */
export interface IPushRelayPush extends IPushRelayTarget {
  payload: string;
}

/** Most pushes one relay request may carry. */
export const PUSH_RELAY_MAX_PUSHES = 50;

export interface IPushRelayRequest {
  pushes: IPushRelayPush[];
}

export interface IPushRelayResult {
  deviceId: string;
  platform: PushPlatform;
  status: "accepted" | "failed";
  /** Provider acceptance is not a device-delivery receipt. */
  providerId?: string;
  error?: {
    code: string;
    retryable: boolean;
    tokenInvalid: boolean;
  };
}

export interface IPushRelayReceipt {
  id: string;
  status: "sending" | "complete";
  createdAt: string;
  completedAt: string | null;
  acceptedCount: number;
  failedCount: number;
  results: IPushRelayResult[];
}

export interface IPushRelayResponse extends IApiResponse {
  receipt: IPushRelayReceipt;
  /** False when providers answered but Redis could not save the final receipt. */
  receiptStored: boolean;
}
