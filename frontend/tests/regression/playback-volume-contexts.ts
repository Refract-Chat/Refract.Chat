import { useSyncExternalStore } from "react";

// Reconstructed after the original fixture was removed by git clean.
const listeners = new Set<() => void>();
let state = {
  peerVolume: 100,
  mobilePeerVolume: null as number | null,
  sharerVolume: 100,
  outputVolume: 100,
  voiceVolume: 100,
  streamVolume: 100,
  soundboardVolume: 100,
  isDeafened: false,
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const usePlayback = () => useSyncExternalStore(subscribe, () => state);

export function updatePlayback(update: Partial<typeof state>) {
  state = { ...state, ...update };
  listeners.forEach((listener) => listener());
}

const members: Array<{ id: number; username: string }> = [];
const getUserIdByGuid = (guid: string) => (guid === "quiet-peer-guid" ? 42 : undefined);

export function useFixtureData() {
  const snapshot = usePlayback();
  return {
    peerSettings: { 42: { volumePercent: snapshot.peerVolume, mobileVolumePercent: snapshot.mobilePeerVolume } },
  };
}

// src/hooks/useUsers: who the participants are
export const useUserLookup = () => ({ users: members, getUserIdByGuid });

export function useLivekit() {
  const snapshot = usePlayback();
  return {
    isDeafened: snapshot.isDeafened,
    audioSettings: {
      outputVolume: snapshot.outputVolume,
      voiceVolume: snapshot.voiceVolume,
      streamVolume: snapshot.streamVolume,
    },
    streamVolumes: { "quiet-peer-guid": snapshot.sharerVolume },
  };
}

export function usePreferences() {
  const snapshot = usePlayback();
  return { preferences: { soundboardVolume: snapshot.soundboardVolume } };
}

// src/hooks/usePeerSettings, from the same fixture
export const usePeerSettings = () => useFixtureData();
