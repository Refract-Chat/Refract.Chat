import { useEffect, useRef } from "react";
import { Directory, Paths } from "expo-file-system";

import { CACHE_RETENTION_MS, useDeviceSettings } from "../contexts/DeviceSettingsContext";
import { purgeCaches } from "../lib/diskCache";

// long enough for the first screens to have drawn from what is kept
const EXPIRE_AFTER_MS = 5000;

/**
 * Once a launch, after the first screens have settled: what is cached on the
 * phone and hasn't been updated for as long as it keeps data (Settings →
 * Storage) is removed. Waits for this phone's saved settings, so data kept
 * "forever" is never removed by the default.
 */
export function CacheExpiryBridge() {
  const { settings, loaded } = useDeviceSettings();
  const retention = useRef(settings.cacheRetention);
  retention.current = settings.cacheRetention;

  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => {
      try {
        const keep = CACHE_RETENTION_MS[retention.current];
        if (keep !== null) purgeCaches(Date.now() - keep);
        // where attachments were kept before lib/diskCache
        const previous = new Directory(Paths.cache, "attachment-previews");
        if (previous.exists) previous.delete();
      } catch (error) {
        console.warn("couldn't expire cached data", error);
      }
    }, EXPIRE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [loaded]);

  return null;
}
