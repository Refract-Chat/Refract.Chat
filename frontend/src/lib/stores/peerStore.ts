import {
  api,
  ClientKind,
  SocketEventType,
  type IClientKind,
  type IPeerSettingUpdate,
  type IUserPeerSetting,
  type IUserStatus,
} from "@refract-chat/sdk";

import { peerVolumeField, peerVolumePercent } from "../callVolume.ts";
import { createKeyedStore, type StoreSession } from "./dataStore.ts";

/**
 * The settings this user holds about other people, by that person's id: a
 * masked status, muting (of messages, and separately of their soundboard
 * clips), call volume, a private note and tags. A peer with everything at
 * its default has no entry.
 *
 * Muting is read while rendering every user row and while deciding what
 * counts as unread, so the whole set is loaded before the first list is
 * drawn (DataBootstrap's startup load), and socket updates from this user's
 * other devices keep it current. Socket handlers read it with `isMuted`
 * rather than waiting for a render.
 */
export type PeerSettings = Readonly<Record<number, IUserPeerSetting>>;

const NO_SETTINGS: PeerSettings = {};
const ALL = "all";

const settings = createKeyedStore<typeof ALL, PeerSettings>();
/** loaded at least once for this session: until then nothing is known to be muted */
let loaded = false;
/** the session the setters write for; see `events` */
let sessionUserId: number | null = null;
/** the newest soundboard mute per peer; an older one's answer is dropped */
const soundboardMutations = new Map<number, object>();

/**
 * Muting changes which messages count as unread. UnreadBridge listens here,
 * so lib/stores/unreadStore puts its requests out of date before a mute is
 * written and counts again once it is.
 */
export interface MuteListener {
  before(): void;
  after(): Promise<void> | void;
}
let muteListener: MuteListener | null = null;

const all = () => settings.get(ALL) ?? NO_SETTINGS;

export function isDefaultPeerSetting(setting: IUserPeerSetting): boolean {
  return (
    !setting.maskedStatus &&
    !setting.isMuted &&
    !setting.soundboardMuted &&
    (setting.volumePercent ?? null) === null &&
    (setting.mobileVolumePercent ?? null) === null &&
    !setting.note &&
    !setting.tags?.length
  );
}

const defaults = (peerId: number): IUserPeerSetting => ({
  peerId,
  maskedStatus: null,
  isMuted: false,
  volumePercent: null,
  mobileVolumePercent: null,
  note: null,
  tags: [],
});

function change(update: (previous: PeerSettings) => PeerSettings) {
  settings.set(ALL, update(all()));
}

/** one peer's setting, or none at all when it is back to every default */
function put(peerId: number, setting: IUserPeerSetting | undefined) {
  change((previous) => {
    const next = { ...previous };
    if (!setting || isDefaultPeerSetting(setting)) delete next[peerId];
    else next[peerId] = setting;
    return next;
  });
}

/** everything held about people, read before the first list is drawn */
async function load(): Promise<void> {
  if (sessionUserId === null) return;
  const requestGeneration = settings.generation;
  const beforeRequest = all();
  try {
    const res = await api.peer.getPeerSettings();
    if (requestGeneration !== settings.generation) return;

    const next: Record<number, IUserPeerSetting> = {};
    (res.peerSettings ?? []).forEach((setting) => {
      next[setting.peerId] = setting;
    });

    // A slow initial read must not undo a newer local or socket update.
    const current = all();
    for (const id of new Set([...Object.keys(beforeRequest), ...Object.keys(current)])) {
      const peerId = Number(id);
      if (beforeRequest[peerId] !== current[peerId]) {
        if (current[peerId]) next[peerId] = current[peerId];
        else delete next[peerId];
      }
    }

    settings.set(ALL, next);
    loaded = true;
  } catch (error) {
    console.debug("failed to load peer settings:", error);
  }
}

/**
 * Write a change to someone's settings. The change shows at once, so the
 * control reflects the click, then is reconciled with what the server stored,
 * which matters because the server normalises some values, such as folding a
 * volume of 100% back to the default.
 */
async function update(peerId: number, changes: IPeerSettingUpdate): Promise<void> {
  const requestGeneration = settings.generation;
  const previous = all()[peerId];
  change((prev) => ({ ...prev, [peerId]: { ...(prev[peerId] ?? defaults(peerId)), ...changes } as IUserPeerSetting }));
  const mutes = changes.isMuted !== undefined;
  if (mutes) muteListener?.before();

  try {
    const res = await api.peer.updatePeerSetting(peerId, changes);
    if (requestGeneration !== settings.generation) return;
    // The dedicated soundboard writer owns this field; an older volume or
    // notification response must not undo a newer soundboard preference.
    change((prev) => ({ ...prev, [peerId]: { ...res.peerSetting, soundboardMuted: !!prev[peerId]?.soundboardMuted } }));
    // Do not depend on a socket echo: the REST write may succeed while offline
    // from Socket.IO, and existing server/group badges must be reconciled too.
    if (mutes) await muteListener?.after();
  } catch (error) {
    console.error("failed to update peer setting", error);
    if (requestGeneration !== settings.generation) return;

    // Roll back this write while retaining the independent soundboard preference.
    put(peerId, {
      ...(previous ?? { peerId, maskedStatus: null, isMuted: false, volumePercent: null }),
      soundboardMuted: !!all()[peerId]?.soundboardMuted,
    });
    if (mutes) void muteListener?.after();
  }
}

/** silence their manual soundboard clips while keeping entrance sounds audible */
async function setSoundboardMuted(peerId: number, muted: boolean): Promise<void> {
  if (sessionUserId === null) throw new Error("Sign in to change soundboard settings.");
  const requestGeneration = settings.generation;
  const previous = all()[peerId];
  const mutation = {};
  soundboardMutations.set(peerId, mutation);
  const isCurrent = () => requestGeneration === settings.generation && soundboardMutations.get(peerId) === mutation;
  const optimistic: IUserPeerSetting = { ...(previous ?? defaults(peerId)), soundboardMuted: muted };
  change((prev) => ({ ...prev, [peerId]: optimistic }));

  const reconcile = (saved: IUserPeerSetting | undefined) => {
    const current = all()[peerId];
    // A newer socket update may already have changed this preference.
    if (current !== optimistic && current?.soundboardMuted !== muted) return;
    // Preserve notification, voice-volume and note edits made while this request was pending.
    put(peerId, current === optimistic ? saved : { ...current, soundboardMuted: saved?.soundboardMuted ?? false });
  };
  try {
    const { peerSetting } = await api.peer.updatePeerSetting(peerId, { soundboardMuted: muted });
    if (isCurrent()) reconcile(peerSetting);
  } catch (error) {
    if (isCurrent()) reconcile(previous);
    // The menu reports failure; the existing peer-setting controls retain their own error behavior.
    throw error;
  } finally {
    if (soundboardMutations.get(peerId) === mutation) soundboardMutations.delete(peerId);
  }
}

/** The session comes with the events: setters write for the user they were asked for. */
function events({ userId }: StoreSession) {
  sessionUserId = userId;
  return {
    // another device of this user changed a setting about someone
    [SocketEventType.PEER_SETTING_UPDATED]: (data: { peerSetting?: IUserPeerSetting }) => {
      const setting = data?.peerSetting;
      if (!setting || typeof setting.peerId !== "number") return;
      put(setting.peerId, setting);
    },
  };
}

export const peerStore = {
  subscribe: settings.subscribe,
  /** every setting held, the same object until one changes */
  all,
  /** for socket handlers and unread counting: the latest, without waiting for a render */
  isMuted: (peerId: number) => !!all()[peerId]?.isMuted,
  /** whether muting is known yet; before then nothing counts as muted */
  isLoaded: () => loaded,
  load,

  setMaskedStatus: (peerId: number, maskedStatus: IUserStatus | null) => update(peerId, { maskedStatus }),
  setMuted: (peerId: number, isMuted: boolean) => update(peerId, { isMuted }),
  setSoundboardMuted,
  /** someone's volume for the app they call from, the desktop one when left out */
  setVolume: (peerId: number, volumePercent: number | null, client: IClientKind = ClientKind.DESKTOP) =>
    update(peerId, { [peerVolumeField(client)]: volumePercent }),
  /** a private note about someone, shown on their profile to you alone; null or empty clears it */
  setNote: (peerId: number, note: string | null) => update(peerId, { note: note?.trim() ? note : null }),
  /** replace every private tag held about a peer; an empty list clears them */
  setTags: (peerId: number, tags: string[]) => update(peerId, { tags }),

  /** playback volume as a percentage, for the app they call from, with the default filled in */
  volume: (peerId: number, client?: IClientKind) => peerVolumePercent(all()[peerId], client),

  onMuteChange(listener: MuteListener): () => void {
    muteListener = listener;
    return () => {
      if (muteListener === listener) muteListener = null;
    };
  },
  events,

  /** on sign-out or account switch: settings about people belong to the account that made them */
  clear() {
    settings.clear();
    loaded = false;
    soundboardMutations.clear();
  },
};
