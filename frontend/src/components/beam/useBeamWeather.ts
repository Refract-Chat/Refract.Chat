import { useEffect, useState } from "react";
import { api, isFreshBeamWeather, type BeamWeather } from "@refract-chat/sdk";

const REFRESH_MS = 15 * 60_000;
const cache = new Map<number, { weather: BeamWeather | null; nextFetch: number }>();

/** No requests when off/backgrounded; readings stay isolated by selected city. */

export function useBeamWeatherState(enabled: boolean, locationId?: number) {
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [checked, setChecked] = useState(false);
  const [appearanceKey, setAppearanceKey] = useState(0);
  useEffect(() => {
    const refresh = () => {
      setChecked(false);
      setRefreshVersion((value) => value + 1);
    };
    window.addEventListener("beam-weather-refresh", refresh);
    return () => window.removeEventListener("beam-weather-refresh", refresh);
  }, []);
  const key = locationId && Number.isSafeInteger(locationId) && locationId > 0 ? locationId : 0;
  const [current, setCurrent] = useState<{ key: number; weather: BeamWeather | null }>(() => ({
    key,
    weather: isFreshBeamWeather(cache.get(key)?.weather) ? cache.get(key)!.weather : null,
  }));

  useEffect(() => {
    setChecked(false);
    if (!enabled) {
      setCurrent({ key, weather: null });
      return;
    }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let initial = true;
    const refresh = async () => {
      clearTimeout(timer);
      if (document.hidden || disposed) return;
      let entry = cache.get(key);
      if (initial || !entry || Date.now() >= entry.nextFetch) {
        const request = new AbortController();
        controller = request;
        try {
          const response = await api.instance.getBeamWeather(key || undefined, { signal: request.signal });
          if (disposed || request.signal.aborted) return;
          entry = {
            weather: isFreshBeamWeather(response.weather) ? response.weather : null,
            nextFetch: Date.now() + (isFreshBeamWeather(response.weather) ? REFRESH_MS : 60_000),
          };
        } catch {
          if (disposed || request.signal.aborted) return;
          entry = {
            weather: isFreshBeamWeather(entry?.weather) ? entry!.weather : null,
            nextFetch: Date.now() + 60_000,
          };
        }
        cache.set(key, entry);
        if (cache.size > 32) cache.delete(cache.keys().next().value!);
      }
      if (disposed || document.hidden) return;
      setChecked(true);
      if (initial) {
        setAppearanceKey((value) => value + 1);
        initial = false;
      }
      setCurrent({ key, weather: isFreshBeamWeather(entry.weather) ? entry.weather : null });
      timer = setTimeout(() => void refresh(), Math.max(1000, entry.nextFetch - Date.now()));
    };
    const visibility = () => {
      clearTimeout(timer);
      controller?.abort();
      if (!document.hidden) void refresh();
    };
    void refresh();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [enabled, key, refreshVersion]);
  return {
    weather: enabled && current.key === key ? current.weather : null,
    checked: enabled && current.key === key && checked,
    appearanceKey,
  };
}
