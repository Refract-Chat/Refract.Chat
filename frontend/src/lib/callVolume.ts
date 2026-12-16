import {
  ClientKind,
  MAX_VOLUME_PERCENT,
  MIN_VOLUME_PERCENT,
  masterVolumePercent,
  normalizeVolumePercent,
  type IClientKind,
  type IUserPeerSetting,
} from "@refract-chat/sdk";
/** Individual remote sources use linear gain: 100% = unity, 400% = four times the samples. */
export const MIN_CALL_VOLUME = MIN_VOLUME_PERCENT;
export const MAX_CALL_VOLUME = MAX_VOLUME_PERCENT;

export function callVolumePercent(value: unknown, fallback = 100): number {
  return normalizeVolumePercent(value, MAX_CALL_VOLUME, fallback);
}

export function normalizeCallLevels<
  T extends {
    inputVolume: number;
    outputVolume: number;
    voiceVolume: number;
    streamVolume: number;
  },
>(settings: T): T {
  return {
    ...settings,
    inputVolume: masterVolumePercent(settings.inputVolume),
    outputVolume: masterVolumePercent(settings.outputVolume),
    voiceVolume: masterVolumePercent(settings.voiceVolume),
    streamVolume: masterVolumePercent(settings.streamVolume),
  };
}

/** the peer setting that holds someone's volume for the app they call from */
export function peerVolumeField(client: IClientKind): "volumePercent" | "mobileVolumePercent" {
  return client === ClientKind.MOBILE ? "mobileVolumePercent" : "volumePercent";
}

/**
 * How loud someone is set to, for the app they are in the call from, with the
 * default filled in. The mobile app has a volume of its own, which defaults to
 * 100% rather than to the desktop one: a phone's microphone is so much louder
 * that a boost meant for someone's headset would be deafening.
 */
export function peerVolumePercent(
  setting: Partial<Pick<IUserPeerSetting, "volumePercent" | "mobileVolumePercent">> | undefined,
  client: IClientKind = ClientKind.DESKTOP,
): number {
  return callVolumePercent(setting?.[peerVolumeField(client)]);
}
