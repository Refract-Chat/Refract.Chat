import { useSyncExternalStore } from "react";
import type { LocalAudioTrack } from "livekit-client";
import type { MicSettings } from "../../src/lib/micPipeline";
import { DEFAULT_VOICE_FILTER_OPTIONS } from "../../src/lib/voiceFilterSettings";

export const rawSettings: MicSettings = {
  voiceFilter: "off",
  voiceFilterOptions: DEFAULT_VOICE_FILTER_OPTIONS,
  voiceFilterSidetone: false,
  voiceFilterSidetoneVolume: 25,
  noiseSuppressionMode: "off",
  inputMode: "voiceActivity",
  autoSensitivity: false,
  sensitivityDb: -100,
  pushToTalkKey: null,
  pushToTalkReleaseMs: 0,
  pushToTalkSoundEnabled: true,
  pushToTalkSoundVolume: 100,
  pushToMuteKey: null,
  channelCount: 1,
  echoCancellation: false,
  autoGainControl: false,
  inputVolume: 100,
};

let snapshot = {
  track: undefined as LocalAudioTrack | undefined,
  settings: rawSettings,
  audioInputDeviceId: "",
  isDeafened: false,
};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const useSnapshot = () => useSyncExternalStore(subscribe, () => snapshot);

export function setBridgeState(update: Partial<typeof snapshot>) {
  snapshot = { ...snapshot, ...update };
  listeners.forEach((listener) => listener());
}

// Only the ?bridgeRegression import of the production bridge resolves its two
// context hooks here. Other regression fixtures retain their ordinary stores.
export function useLocalParticipant() {
  const { track } = useSnapshot();
  return { microphoneTrack: track ? { track } : undefined };
}

export function useLivekit() {
  const { settings, audioInputDeviceId, isDeafened } = useSnapshot();
  return { audioSettings: settings, audioInputDeviceId, isDeafened };
}
