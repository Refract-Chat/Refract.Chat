import {
  api,
  DEFAULT_AUDIO_MAX_KBPS,
  DEFAULT_BUZZ_COOLDOWN_SECONDS,
  DEFAULT_CAMERA_MAX_KBPS,
  DEFAULT_SCREEN_SHARE_MAX_KBPS,
  DEFAULT_SOURCE_CODE_URL,
  SocketEventType,
  type IBuzzLimits,
  type IGifSettings,
  type IProfileLimits,
  type IStreamingLimits,
  type IUploadLimits,
} from "@refract-chat/sdk";

import { FALLBACK_PROFILE_LIMITS, FALLBACK_UPLOAD_LIMITS } from "../attachments.ts";
import { createKeyedStore } from "./dataStore.ts";

/**
 * What this instance offers and allows, with conservative defaults until it
 * says. It is the same for every account, so signing in as someone else keeps
 * it; it is read again when the instance's settings change and after the
 * socket was away.
 */
export interface InstanceConfig {
  /** not offered until the instance says so; the server refuses it anyway when off */
  usersCanCreateServers: boolean;
  /** people on other instances can be reached by address (user@instance) */
  federationEnabled: boolean;
  /** what this instance accepts as attachments */
  uploadLimits: IUploadLimits;
  /** what this instance lets people put on their profiles */
  profileLimits: IProfileLimits;
  /** the most each kind of call stream may send, in bits per second */
  streamingLimits: IStreamingLimits;
  /** whether `/buzz` is available here, and how often */
  buzzLimits: IBuzzLimits;
  /** whether the composer offers GIF search */
  gifSettings: IGifSettings;
  /** whether the instance implements call activities */
  activitiesSupported: boolean;
  developerMode: boolean;
  /** where this instance offers its source, as the AGPL requires */
  sourceCodeUrl: string;
}

// what an instance that reports nothing about GIFs gets: search needs its api key
const GIFS_DISABLED: IGifSettings = { enabled: false, provider: null };
// an instance that does not report its buzz rules is assumed to allow them
const BUZZ_ALLOWED: IBuzzLimits = { enabled: true, cooldownSeconds: DEFAULT_BUZZ_COOLDOWN_SECONDS };
// what an instance that reports no streaming ceilings gets: the SDK's defaults
const FALLBACK_STREAMING_LIMITS: IStreamingLimits = {
  screenShareMaxBitrate: DEFAULT_SCREEN_SHARE_MAX_KBPS * 1000,
  cameraMaxBitrate: DEFAULT_CAMERA_MAX_KBPS * 1000,
  audioMaxBitrate: DEFAULT_AUDIO_MAX_KBPS * 1000,
};

export const DEFAULT_INSTANCE_CONFIG: InstanceConfig = {
  usersCanCreateServers: false,
  federationEnabled: false,
  uploadLimits: FALLBACK_UPLOAD_LIMITS,
  profileLimits: FALLBACK_PROFILE_LIMITS,
  streamingLimits: FALLBACK_STREAMING_LIMITS,
  buzzLimits: BUZZ_ALLOWED,
  gifSettings: GIFS_DISABLED,
  activitiesSupported: false,
  developerMode: false,
  sourceCodeUrl: DEFAULT_SOURCE_CODE_URL,
};

const CONFIG = "local";
const config = createKeyedStore<typeof CONFIG, InstanceConfig>();
/** the newest request; an answer to an older one is dropped */
let revision = 0;

const current = () => config.get(CONFIG) ?? DEFAULT_INSTANCE_CONFIG;

/** read the instance's details; rejects when they could not be read, leaving what is held */
async function load(): Promise<void> {
  const request = ++revision;
  const { instanceDetails } = await api.instance.getLocalDetails();
  // a delayed fetch from before a live settings change must not undo the newer settings
  if (request !== revision) return;
  config.set(CONFIG, {
    usersCanCreateServers: instanceDetails.usersCanCreateServers ?? true,
    federationEnabled: instanceDetails.federation === true,
    uploadLimits: instanceDetails.uploads ?? FALLBACK_UPLOAD_LIMITS,
    profileLimits: instanceDetails.profiles ?? FALLBACK_PROFILE_LIMITS,
    streamingLimits: instanceDetails.streaming ?? FALLBACK_STREAMING_LIMITS,
    buzzLimits: instanceDetails.buzz ?? BUZZ_ALLOWED,
    gifSettings: instanceDetails.gifs ?? GIFS_DISABLED,
    activitiesSupported: instanceDetails.activities === true,
    developerMode: instanceDetails.developerMode ?? false,
    sourceCodeUrl: instanceDetails.sourceCodeUrl ?? DEFAULT_SOURCE_CODE_URL,
  });
}

/** the details could not be read at all: offer only what is safe without them */
function resetAfterFailure() {
  config.set(CONFIG, {
    ...current(),
    usersCanCreateServers: false,
    uploadLimits: FALLBACK_UPLOAD_LIMITS,
    buzzLimits: BUZZ_ALLOWED,
    gifSettings: GIFS_DISABLED,
    activitiesSupported: false,
    developerMode: false,
  });
}

function loadQuietly() {
  void load().catch((error) => console.debug("Could not refresh instance settings", error));
}

function events() {
  return {
    [SocketEventType.INSTANCE_SETTINGS_CHANGED]: loadQuietly,
    // a disconnected client may miss a theme change or rollback while away
    connect: loadQuietly,
  };
}

export const instanceStore = {
  subscribe: config.subscribe,
  /** the whole configuration, the same object until it changes */
  get: (): InstanceConfig => current(),
  load,
  resetAfterFailure,
  events,

  /** another account on the same instance: what the instance offers is the same, so nothing goes */
  clear() {},
};
