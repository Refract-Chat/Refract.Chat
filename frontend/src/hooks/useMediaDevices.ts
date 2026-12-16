import { useCallback, useEffect, useRef, useState } from "react";

import { SHARE_AUDIO_DEVICE_NAMES } from "../../../electron/src/shared/desktopProtocol.ts";

// Chromium lists these alongside the real devices. They only stand for "whatever
// the system picks", which callers offer as their own "System default" entry.
const PSEUDO_DEVICE_IDS = new Set(["default", "communications"]);

/** the desktop app's own devices for a Linux share's sound, which come and go with the share */
const isShareAudioDevice = (device: MediaDeviceInfo) =>
  SHARE_AUDIO_DEVICE_NAMES.some((name) => device.label.includes(name));

/**
 * The media devices available, kept current as they are plugged in and out.
 *
 * Asks for microphone and camera access once if nothing can be listed yet,
 * since browsers hide devices (and all their labels) until it is granted.
 */
export function useMediaDevices() {
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const hasRequestedPermissionsRef = useRef(false);

  const applyEnumeratedDevices = useCallback((devices: MediaDeviceInfo[]) => {
    const real = devices.filter(
      (device) => device.deviceId !== "" && !PSEUDO_DEVICE_IDS.has(device.deviceId) && !isShareAudioDevice(device),
    );
    setAudioInputs(real.filter((device) => device.kind === "audioinput"));
    setAudioOutputs(real.filter((device) => device.kind === "audiooutput"));
    setVideoInputs(real.filter((device) => device.kind === "videoinput"));
  }, []);

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
      setLoading(false);
      return;
    }

    try {
      const mediaDevices = navigator.mediaDevices;
      let devices = await mediaDevices.enumerateDevices();

      const hasDetectableDevices = devices.some(
        (device) => (device.kind === "audioinput" || device.kind === "videoinput") && device.deviceId !== "",
      );

      if (!hasDetectableDevices && !hasRequestedPermissionsRef.current && mediaDevices.getUserMedia) {
        hasRequestedPermissionsRef.current = true;

        const permissionProbes: MediaStreamConstraints[] = [{ audio: true }, { video: true }];

        for (const constraints of permissionProbes) {
          try {
            const stream = await mediaDevices.getUserMedia(constraints);
            stream.getTracks().forEach((track) => track.stop());
          } catch (probeError) {
            console.debug("media permission probe failed", probeError);
          }
        }

        devices = await mediaDevices.enumerateDevices();
      }

      applyEnumeratedDevices(devices);
    } catch (error) {
      console.error("failed to enumerate media devices", error);
    } finally {
      setLoading(false);
    }
  }, [applyEnumeratedDevices]);

  useEffect(() => {
    refreshDevices();

    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.addEventListener) return;

    mediaDevices.addEventListener("devicechange", refreshDevices);
    return () => {
      mediaDevices.removeEventListener("devicechange", refreshDevices);
    };
  }, [refreshDevices]);

  return {
    audioInputs,
    audioOutputs,
    videoInputs,
    loading,
  };
}

export function getDeviceLabel(device: MediaDeviceInfo, index: number, fallback: string) {
  const label = device.label?.trim();
  if (label) return label;
  return `${fallback} ${index + 1}`;
}
