import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import { Directory, File, Paths } from "expo-file-system";
import { ConnectionState, RoomEvent, Track, type RemoteParticipant } from "livekit-client";
import {
  api,
  canSendSoundboardData,
  ChannelType,
  ENTRANCE_SOUND_ATTRIBUTE,
  SOUNDBOARD_DATA_TOPIC,
  soundVolumePercent,
  SoundboardDataReceiver,
  SocketEventType,
  type ISoundboardSound,
  type IUserPeerSetting,
} from "@refract-chat/sdk";

import { callUserId } from "../lib/callPeople";
import { resolveMediaUrl } from "../lib/media";
import { playsOnIos, SOUND_FILE_EXTENSIONS, SOUND_HEADER_BYTES, soundFileExtension } from "../lib/soundFormat";
import { useCall } from "./CallContext";
import { useData } from "./DataContext";
import { useLivePresence } from "./LivePresenceContext";
import { usePreferences } from "./PreferencesContext";
import { useSession } from "./SessionContext";
import { useSocket } from "./SocketContext";

interface SoundboardValue {
  canPlay: boolean;
  playingSoundId: number | null;
  play: (sound: ISoundboardSound) => Promise<void>;
  stop: () => Promise<void>;
  isPeerMuted: (userId: number) => boolean;
  setPeerMuted: (userId: number, muted: boolean) => Promise<void>;
}
const SoundboardContext = createContext<SoundboardValue | null>(null);

type SavedSound = { uri: string; extension: string };
const downloads = new Map<string, Promise<SavedSound>>();

/**
 * A clip as a local file. The instance serves clips from an address with no
 * extension, and iOS picks a local file's decoder by extension alone, so each
 * is saved under the one its first bytes declare: without it nothing plays on
 * an iPhone, and the player reports no more than "cannot open".
 */
function savedSound(instanceUrl: string, sound: ISoundboardSound, url: string): Promise<SavedSound> {
  const pending = downloads.get(url);
  if (pending) return pending;
  const folder = new Directory(Paths.cache, "soundboard");
  // a GUID's colons are kept out of the file name too; an older host's sound may carry no GUID
  const clip = String(sound.guid ?? sound.id).replace(/[^a-z0-9-]/gi, "_");
  const name = `${instanceUrl.replace(/[^a-z0-9]/gi, "_").slice(0, 100)}_${clip}`;
  for (const extension of SOUND_FILE_EXTENSIONS) {
    const saved = new File(folder, `${name}.${extension}`);
    if (saved.exists) return Promise.resolve({ uri: saved.uri, extension });
  }
  const download = (async () => {
    folder.create({ idempotent: true, intermediates: true });
    const fetched = new File(folder, name);
    try {
      await File.downloadFileAsync(url, fetched, { idempotent: true });
      const handle = fetched.open();
      let extension: string | null;
      try {
        extension = soundFileExtension(await handle.readBytes(SOUND_HEADER_BYTES));
      } finally {
        handle.close();
      }
      if (!extension) throw new Error(`"${sound.name}" isn't an audio file this phone can play.`);
      const saved = new File(folder, `${name}.${extension}`);
      await fetched.move(saved);
      return { uri: saved.uri, extension };
    } catch (error) {
      // a download cut off part way would otherwise be tried, broken, from then on
      try {
        const partial = new File(folder, name);
        if (partial.exists) partial.delete();
      } catch {
        // the failed download is the error worth reporting
      }
      throw error;
    }
  })().finally(() => downloads.delete(url));
  downloads.set(url, download);
  return download;
}

async function cachedSound(instanceUrl: string, sound: ISoundboardSound): Promise<string> {
  const url = resolveMediaUrl(instanceUrl, sound.url);
  if (!url) throw new Error("This sound has no audio file.");
  const { uri, extension } = await savedSound(instanceUrl, sound, url);
  if (Platform.OS === "ios" && !playsOnIos(extension)) {
    throw new Error(
      `"${sound.name}" is in a format iPhones can't play. Whoever manages the soundboard can upload it again as an MP3 or M4A.`,
    );
  }
  return uri;
}

/** Clip playback shares LiveKit's audio session; it never reconfigures or ends the call's audio. */
export function SoundboardProvider({ children }: { children: React.ReactNode }) {
  const { room, channel, channelId, status, deafened } = useCall();
  const { instanceUrl, user, token } = useSession();
  const { socket } = useSocket();
  const { preferences } = usePreferences();
  const { servers, userIdByGuid } = useData();
  const { liveUsers } = useLivePresence();
  const [peerSettings, setPeerSettings] = useState<Record<number, IUserPeerSetting>>({});
  const peerSettingsRef = useRef(peerSettings);
  peerSettingsRef.current = peerSettings;
  // Settings are kept per person by their id here, which a voice identity (a GUID) leads to.
  // The id in their token is the call host's, and names someone else's settings on another instance.
  const roster = liveUsers(channelId ?? 0);
  const peerMuted = useCallback(
    (identity: string) => {
      const peerId = callUserId(identity, userIdByGuid, roster);
      return peerId !== null && peerSettingsRef.current[peerId]?.soundboardMuted === true;
    },
    [userIdByGuid, roster],
  );
  const peerMutedRef = useRef(peerMuted);
  peerMutedRef.current = peerMuted;
  const account = `${instanceUrl}:${user?.id}`;
  const accountRef = useRef(account);
  accountRef.current = account;
  const peerRevision = useRef(0);
  const peerChanges = useRef(new Map<number, number>());
  const peerAccount = useRef(account);
  const applyPeerSetting = useCallback((setting: IUserPeerSetting) => {
    peerChanges.current.set(setting.peerId, ++peerRevision.current);
    const next = { ...peerSettingsRef.current, [setting.peerId]: setting };
    peerSettingsRef.current = next;
    setPeerSettings(next);
  }, []);
  useEffect(() => {
    if (peerAccount.current !== account) {
      peerAccount.current = account;
      peerSettingsRef.current = {};
      setPeerSettings({});
      peerChanges.current.clear();
    }
    let active = true;
    let latestRequest = 0;
    const load = async () => {
      const revision = peerRevision.current;
      const request = ++latestRequest;
      try {
        const { peerSettings: settings } = await api.peer.getPeerSettings();
        if (!active || request !== latestRequest) return;
        const next = Object.fromEntries(settings.map((setting) => [setting.peerId, setting]));
        // Preserve changes that arrived while the list was loading, without
        // dropping other peers from that snapshot.
        for (const setting of Object.values(peerSettingsRef.current)) {
          if ((peerChanges.current.get(setting.peerId) ?? 0) > revision) next[setting.peerId] = setting;
        }
        peerSettingsRef.current = next;
        setPeerSettings(next);
      } catch (error) {
        if (active) console.warn("couldn't load soundboard mutes", error);
      }
    };
    const changed = ({ peerSetting }: { peerSetting: IUserPeerSetting }) => {
      if (!active || !peerSetting) return;
      applyPeerSetting(peerSetting);
    };
    const off = [socket.on(SocketEventType.PEER_SETTING_UPDATED, changed), socket.on("connect", load)];
    if (user?.id && token) void load();
    return () => {
      active = false;
      off.forEach((unsubscribe) => unsubscribe());
    };
  }, [socket, account, user?.id, token, applyPeerSetting]);
  const isPeerMuted = useCallback((userId: number) => peerSettings[userId]?.soundboardMuted === true, [peerSettings]);
  const setPeerMuted = useCallback(
    async (userId: number, muted: boolean) => {
      const currentAccount = accountRef.current;
      const { peerSetting } = await api.peer.updatePeerSetting(userId, { soundboardMuted: muted });
      if (currentAccount !== accountRef.current) return;
      applyPeerSetting(peerSetting);
    },
    [applyPeerSetting],
  );
  const serverId = channel?.type === ChannelType.SERVER_VOICE ? channel.serverId : null;
  const serverGuid = servers.find((server) => server.id === serverId)?.guid;
  const [playingSoundId, setPlayingSoundId] = useState<number | null>(null);
  const receiverRef = useRef<SoundboardDataReceiver<string> | null>(null);
  const sequence = useRef(0);
  const players = useRef(new Map<string, { player: AudioPlayer; volume: number }>());
  const level = deafened ? 0 : soundVolumePercent(preferences.soundboardVolume) / 100;
  const levelRef = useRef(level);
  levelRef.current = level;
  const canPlay = !!serverId && status === "connected" && canSendSoundboardData(room?.localParticipant.permissions);

  useEffect(() => {
    if (!room || !serverId || !instanceUrl) return;
    sequence.current = 0;
    const allowed = (identity: string) => {
      const participant =
        identity === room.localParticipant.identity ? room.localParticipant : room.remoteParticipants.get(identity);
      return room.state === ConnectionState.Connected && canSendSoundboardData(participant?.permissions);
    };
    const entranceSound = (identity: string) => {
      const participant =
        identity === room.localParticipant.identity ? room.localParticipant : room.remoteParticipants.get(identity);
      return Number(participant?.attributes[ENTRANCE_SOUND_ATTRIBUTE]) || null;
    };
    const receiver = new SoundboardDataReceiver<string>({
      serverId,
      serverGuid,
      allowed,
      muted: (identity) => peerMutedRef.current(identity),
      entranceSound,
      sounds: () => api.soundboard.list(serverId).then(({ sounds }) => sounds),
      prepare: (sound) => cachedSound(instanceUrl, sound),
      play: (identity, sound, uri, entrance) => {
        const local = identity === room.localParticipant.identity;
        const player = createAudioPlayer({ uri }, { keepAudioSessionActive: true });
        // Native playback cannot normalize decoded samples like the desktop player.
        // Reserve headroom for the join cue (peak < 0.15) even for full-scale uploads.
        const volume = (soundVolumePercent(sound.volume) / 100) * (entrance ? 0.75 : 1);
        player.volume = volume * levelRef.current;
        players.current.set(identity, { player, volume });
        let removed = false;
        const finish = () => {
          if (removed) return;
          removed = true;
          clearTimeout(timeout);
          subscription.remove();
          // remove() only forgets the player; on both platforms it keeps sounding until
          // released, which made Stop do nothing audible
          player.pause();
          player.remove();
          player.release();
          if (players.current.get(identity)?.player === player) {
            players.current.delete(identity);
            if (local) setPlayingSoundId(null);
          }
        };
        const subscription = player.addListener("playbackStatusUpdate", (state) => {
          // the player gives up silently otherwise, which reads as the soundboard doing nothing
          if (state.error) console.warn(`couldn't play "${sound.name}"`, state.error);
          if (state.didJustFinish || state.error) finish();
        });
        const timeout = setTimeout(finish, Math.min(30_000, Math.max(0, sound.durationMs)) + 5000);
        if (local) setPlayingSoundId(sound.id);
        player.play();
        return finish;
      },
    });
    receiverRef.current = receiver;
    const received = (
      payload: Uint8Array,
      participant: RemoteParticipant | undefined,
      _kind: unknown,
      topic?: string,
    ) => {
      if (topic === SOUNDBOARD_DATA_TOPIC && participant) {
        void receiver
          .receive(payload, participant.identity)
          .catch((error) => console.warn("couldn't play sound", error));
      }
    };
    let entered = false;
    const refresh = () => {
      receiver.refresh();
      if (entered || !allowed(room.localParticipant.identity)) return;
      entered = true;
      const soundId = entranceSound(room.localParticipant.identity);
      if (soundId) {
        const payload = new TextEncoder().encode(
          JSON.stringify({ serverId, serverGuid, soundId, sequence: ++sequence.current, kind: "entrance" }),
        );
        void room.localParticipant
          .publishData(payload, { reliable: true, topic: SOUNDBOARD_DATA_TOPIC })
          .then(() => receiver.receive(payload, room.localParticipant.identity))
          .catch((error) => console.warn("couldn't play entrance sound", error));
      }
    };
    const disconnected = (participant: RemoteParticipant) => receiver.forget(participant.identity);
    room.on(RoomEvent.DataReceived, received);
    room.on(RoomEvent.ParticipantPermissionsChanged, refresh);
    room.on(RoomEvent.ParticipantDisconnected, disconnected);
    room.on(RoomEvent.ConnectionStateChanged, refresh);
    refresh();
    return () => {
      room.off(RoomEvent.DataReceived, received);
      room.off(RoomEvent.ParticipantPermissionsChanged, refresh);
      room.off(RoomEvent.ParticipantDisconnected, disconnected);
      room.off(RoomEvent.ConnectionStateChanged, refresh);
      receiver.dispose();
      if (receiverRef.current === receiver) receiverRef.current = null;
      setPlayingSoundId(null);
    };
  }, [room, serverId, serverGuid, instanceUrl]);

  useEffect(() => {
    receiverRef.current?.refresh();
    players.current.forEach(({ player, volume }) => (player.volume = volume * level));
    if (!room) return;
    const apply = () => {
      room.remoteParticipants.forEach((participant) => {
        // Desktop soundboard clips arrive on a separate Unknown-source audio track.
        const volume = peerMuted(participant.identity) ? 0 : level;
        participant.setVolume(Math.max(0.00001, volume), Track.Source.Unknown as Track.Source.Microphone);
        const track = participant.getTrackPublication(Track.Source.Unknown)?.track;
        if (track) track.mediaStreamTrack.enabled = volume > 0 && !track.isMuted;
      });
    };
    apply();
    room.on(RoomEvent.TrackSubscribed, apply);
    room.on(RoomEvent.ParticipantConnected, apply);
    room.on(RoomEvent.TrackMuted, apply);
    room.on(RoomEvent.TrackUnmuted, apply);
    return () => {
      room.off(RoomEvent.TrackSubscribed, apply);
      room.off(RoomEvent.ParticipantConnected, apply);
      room.off(RoomEvent.TrackMuted, apply);
      room.off(RoomEvent.TrackUnmuted, apply);
    };
  }, [room, level, peerSettings, peerMuted]);

  const publish = useCallback(
    async (soundId: number | null) => {
      if (
        !room ||
        !serverId ||
        room.state !== ConnectionState.Connected ||
        !canSendSoundboardData(room.localParticipant.permissions)
      )
        throw new Error("The soundboard is unavailable in this channel.");
      const receiver = receiverRef.current;
      const payload = new TextEncoder().encode(
        JSON.stringify({ serverId, serverGuid, soundId, sequence: ++sequence.current }),
      );
      // Cut off a clip or download immediately, before waiting for the network.
      receiver?.stop(room.localParticipant.identity);
      await room.localParticipant.publishData(payload, { reliable: true, topic: SOUNDBOARD_DATA_TOPIC });
      if (receiverRef.current === receiver) await receiver?.receive(payload, room.localParticipant.identity);
    },
    [room, serverId, serverGuid],
  );
  const play = useCallback(
    async (sound: ISoundboardSound) => {
      if (sound.serverId !== serverId) throw new Error("This sound belongs to another server.");
      await publish(sound.id);
    },
    [publish, serverId],
  );
  const stop = useCallback(() => publish(null), [publish]);
  const value = useMemo(
    () => ({ canPlay, playingSoundId, play, stop, isPeerMuted, setPeerMuted }),
    [canPlay, playingSoundId, play, stop, isPeerMuted, setPeerMuted],
  );
  return <SoundboardContext.Provider value={value}>{children}</SoundboardContext.Provider>;
}

export function useSoundboard(): SoundboardValue {
  const value = useContext(SoundboardContext);
  if (!value) throw new Error("useSoundboard must be used within SoundboardProvider");
  return value;
}
