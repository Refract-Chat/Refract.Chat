import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { storage } from "../lib/storage";

export type CameraFacing = "user" | "environment";
export type CameraQuality = "h720" | "h540" | "h360";
export type CacheRetention = "week" | "month" | "quarter" | "forever";

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long cached data (lib/diskCache) is kept after it was last updated; null for until it is cleared. */
export const CACHE_RETENTION_MS: Record<CacheRetention, number | null> = {
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
  quarter: 90 * DAY_MS,
  forever: null,
};

/**
 * This phone's own settings (Settings → This device): how its camera, calls and
 * uploads behave. Unlike preferences they stay on the device rather than
 * following the account, since another phone or the web has its own hardware.
 */
export interface DeviceSettings {
  /** the lens the camera opens with in a call */
  cameraFacing: CameraFacing;
  /** the camera's capture size; smaller saves mobile data */
  cameraQuality: CameraQuality;
  /** calls start on the loudspeaker rather than the earpiece */
  startOnSpeaker: boolean;
  /** filter background noise from the microphone (echo cancellation stays on) */
  noiseSuppression: boolean;
  /** send photos more compressed, to save data */
  smallerPhotos: boolean;
  /** how long what is cached on the phone is kept without being updated (Settings → Storage) */
  cacheRetention: CacheRetention;
}

export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = {
  cameraFacing: "user",
  cameraQuality: "h720",
  startOnSpeaker: true,
  noiseSuppression: true,
  smallerPhotos: false,
  cacheRetention: "month",
};

const CAMERA_QUALITIES: CameraQuality[] = ["h720", "h540", "h360"];

/** What was saved, keeping only values this version understands. */
function readSettings(saved: Record<string, unknown> | null): DeviceSettings {
  const settings = { ...DEFAULT_DEVICE_SETTINGS };
  if (!saved) return settings;
  if (saved.cameraFacing === "user" || saved.cameraFacing === "environment") settings.cameraFacing = saved.cameraFacing;
  if (CAMERA_QUALITIES.includes(saved.cameraQuality as CameraQuality)) {
    settings.cameraQuality = saved.cameraQuality as CameraQuality;
  }
  if (typeof saved.cacheRetention === "string" && saved.cacheRetention in CACHE_RETENTION_MS) {
    settings.cacheRetention = saved.cacheRetention as CacheRetention;
  }
  for (const key of ["startOnSpeaker", "noiseSuppression", "smallerPhotos"] as const) {
    if (typeof saved[key] === "boolean") settings[key] = saved[key];
  }
  return settings;
}

interface DeviceSettingsValue {
  settings: DeviceSettings;
  /** whether `settings` are this phone's saved ones yet, rather than the defaults */
  loaded: boolean;
  updateSettings: (changes: Partial<DeviceSettings>) => void;
}

const DeviceSettingsContext = createContext<DeviceSettingsValue | null>(null);

export function DeviceSettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<DeviceSettings>(DEFAULT_DEVICE_SETTINGS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void storage.getDeviceSettings().then((saved) => {
      setSettings(readSettings(saved));
      setLoaded(true);
    });
  }, []);

  const updateSettings = useCallback((changes: Partial<DeviceSettings>) => {
    setSettings((previous) => {
      const next = { ...previous, ...changes };
      void storage.setDeviceSettings(next);
      return next;
    });
  }, []);

  const value = useMemo(() => ({ settings, loaded, updateSettings }), [settings, loaded, updateSettings]);
  return <DeviceSettingsContext.Provider value={value}>{children}</DeviceSettingsContext.Provider>;
}

export function useDeviceSettings(): DeviceSettingsValue {
  const context = useContext(DeviceSettingsContext);
  if (!context) throw new Error("useDeviceSettings must be used within DeviceSettingsProvider");
  return context;
}
