import { fetchBeamProvider, type BeamProviderFetch } from "./beamProvider";
import { isFreshBeamWeather, type BeamLocation, type BeamWeather } from "@refract-chat/sdk";

const REFRESH_MS = 15 * 60_000;
const RETRY_MS = 60_000;
const LOCATION_TTL_MS = 24 * 60 * 60_000;
const MAX_CACHE_ENTRIES = 256;
const GEOCODING_ORIGIN = "https://geocoding-api.open-meteo.com";
const FORECAST_ORIGIN = "https://api.open-meteo.com";

interface ResolvedLocation extends BeamLocation {
  latitude: number;
  longitude: number;
}

const PERTH: ResolvedLocation = {
  id: 0,
  name: "Perth",
  countryCode: "AU",
  country: "Australia",
  latitude: -31.9523,
  longitude: 115.8613,
};

function forecastUrl(location: ResolvedLocation): string {
  const url = new URL("/v1/forecast", FORECAST_ORIGIN);
  url.search = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current: "temperature_2m,weather_code,wind_speed_10m,wind_gusts_10m,precipitation,is_day",
    temperature_unit: "celsius",
    wind_speed_unit: "kmh",
    precipitation_unit: "mm",
    timeformat: "unixtime",
    timezone: "auto",
  }).toString();
  return url.toString();
}

export const BEAM_WEATHER_URL = forecastUrl(PERTH);

function parseLocation(value: unknown): ResolvedLocation | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (
    !Number.isSafeInteger(item.id) ||
    Number(item.id) <= 0 ||
    typeof item.name !== "string" ||
    !item.name.trim() ||
    typeof item.country_code !== "string" ||
    !/^[A-Z]{2}$/.test(item.country_code) ||
    typeof item.country !== "string" ||
    !item.country.trim() ||
    typeof item.latitude !== "number" ||
    !Number.isFinite(item.latitude) ||
    Math.abs(item.latitude) > 90 ||
    typeof item.longitude !== "number" ||
    !Number.isFinite(item.longitude) ||
    Math.abs(item.longitude) > 180
  )
    return null;
  return {
    id: item.id as number,
    name: item.name.slice(0, 100),
    countryCode: item.country_code,
    country: item.country.slice(0, 100),
    ...(typeof item.admin1 === "string" && item.admin1.trim() ? { admin1: item.admin1.slice(0, 100) } : {}),
    latitude: item.latitude,
    longitude: item.longitude,
  };
}

/** Resolve IDs on the server, so a saved preference cannot inject coordinates or a URL. */
export function createBeamLocationService(fetcher: BeamProviderFetch = fetchBeamProvider, now = Date.now) {
  const resolved = new Map<number, { location: ResolvedLocation; expires: number }>();
  const resolving = new Map<number, Promise<ResolvedLocation | null>>();
  const searches = new Map<string, { locations: BeamLocation[]; expires: number }>();
  const searching = new Map<string, Promise<BeamLocation[] | null>>();
  const keepBounded = <K, V>(map: Map<K, V>) => {
    if (map.size > MAX_CACHE_ENTRIES) map.delete(map.keys().next().value!);
  };
  return {
    async resolve(id: number): Promise<ResolvedLocation | null> {
      if (!Number.isSafeInteger(id) || id <= 0) return null;
      const cached = resolved.get(id);
      if (cached && cached.expires > now()) return cached.location;
      if (resolving.has(id)) return resolving.get(id)!;
      const pending = (async () => {
        try {
          const response = await fetcher(`${GEOCODING_ORIGIN}/v1/get?id=${id}`, { signal: AbortSignal.timeout(8000) });
          if (!response.ok) return null;
          const location = parseLocation(await response.json());
          if (!location || location.id !== id) return null;
          resolved.set(id, { location, expires: now() + LOCATION_TTL_MS });
          keepBounded(resolved);
          return location;
        } catch {
          return null;
        } finally {
          resolving.delete(id);
        }
      })();
      resolving.set(id, pending);
      return pending;
    },
    async search(countryCode: string, name: string): Promise<BeamLocation[] | null> {
      if (!/^[A-Z]{2}$/.test(countryCode) || name.trim().length < 2 || name.length > 100) return [];
      const key = `${countryCode}:${name.trim().toLowerCase()}`;
      const cached = searches.get(key);
      if (cached && cached.expires > now()) return cached.locations;
      if (searching.has(key)) return searching.get(key)!;
      const pending = (async () => {
        try {
          const url = new URL("/v1/search", GEOCODING_ORIGIN);
          url.search = new URLSearchParams({ name: name.trim(), countryCode, count: "20", language: "en" }).toString();
          const response = await fetcher(url.toString(), { signal: AbortSignal.timeout(8000) });
          if (!response.ok) {
            console.warn("[Beam] City search provider returned HTTP", response.status);
            return null;
          }
          const body = (await response.json()) as { results?: unknown };
          const locations = (Array.isArray(body?.results) ? body.results : [])
            .map(parseLocation)
            .filter((item): item is ResolvedLocation => item !== null && item.countryCode === countryCode)
            .map(({ id, name, countryCode, country, admin1 }) => ({ id, name, countryCode, country, admin1 }));
          searches.set(key, { locations, expires: now() + LOCATION_TTL_MS });
          keepBounded(searches);
          return locations;
        } catch (error) {
          const name = error instanceof Error ? error.name : "UnknownError";
          const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined)?.code : undefined;
          console.warn("[Beam] City search provider request failed", {
            name: /^[A-Za-z]+$/.test(name) ? name : "Error",
            code: typeof cause === "string" && /^[A-Z0-9_]+$/.test(cause) ? cause : undefined,
          });

          return null;
        } finally {
          searching.delete(key);
        }
      })();
      searching.set(key, pending);
      return pending;
    },
  };
}

export const beamLocationService = createBeamLocationService();

export function parseBeamWeather(payload: unknown, now = Date.now(), location = "Perth"): BeamWeather | null {
  const current = (payload as { current?: Record<string, unknown> } | null)?.current;
  if (!current) return null;
  const fields = [
    "time",
    "temperature_2m",
    "weather_code",
    "wind_speed_10m",
    "wind_gusts_10m",
    "precipitation",
    "is_day",
  ];
  if (fields.some((key) => typeof current[key] !== "number" || !Number.isFinite(current[key]))) return null;
  const value = current as Record<string, number>;
  if (
    ![0, 1].includes(value.is_day) ||
    !Number.isInteger(value.weather_code) ||
    value.weather_code < 0 ||
    value.weather_code > 99 ||
    value.temperature_2m < -100 ||
    value.temperature_2m > 70 ||
    value.wind_speed_10m < 0 ||
    value.wind_gusts_10m < 0 ||
    value.precipitation < 0
  )
    return null;
  const weather: BeamWeather = {
    location,
    observedAt: value.time * 1000,
    temperatureC: value.temperature_2m,
    weatherCode: value.weather_code,
    windKmh: value.wind_speed_10m,
    gustKmh: value.wind_gusts_10m,
    precipitationMm: value.precipitation,
    isDay: value.is_day === 1,
  };
  return isFreshBeamWeather(weather, now) ? weather : null;
}

/** Separate city caches, coalesced across clients; no polling when nobody asks. */
export function createBeamWeatherService(
  fetcher: BeamProviderFetch = fetchBeamProvider,
  now = Date.now,
  resolve: (id: number) => Promise<ResolvedLocation | null> = (id) => beamLocationService.resolve(id),
) {
  const cache = new Map<
    number,
    { cached: BeamWeather | null; nextFetch: number; pending: Promise<BeamWeather | null> | null }
  >();
  return {
    get(locationId = 0): Promise<BeamWeather | null> {
      if (!Number.isSafeInteger(locationId) || locationId < 0) return Promise.resolve(null);
      let state = cache.get(locationId);
      if (!state) {
        state = { cached: null, nextFetch: 0, pending: null };
        cache.set(locationId, state);
        if (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
      }
      const entry = state;
      const fresh = () => (isFreshBeamWeather(entry.cached, now()) ? entry.cached : null);
      if (entry.pending) return entry.pending;
      if (now() < entry.nextFetch) return Promise.resolve(fresh());
      entry.pending = (async () => {
        entry.nextFetch = now() + RETRY_MS;
        try {
          const location = locationId === 0 ? PERTH : await resolve(locationId);
          if (!location) return fresh();
          const response = await fetcher(forecastUrl(location), { signal: AbortSignal.timeout(8000) });
          if (!response.ok) return fresh();
          const weather = parseBeamWeather(await response.json(), now(), location.name);
          if (weather) {
            entry.cached = weather;
            entry.nextFetch = now() + REFRESH_MS;
          }
          return fresh();
        } catch {
          return fresh();
        } finally {
          entry.pending = null;
        }
      })();
      return entry.pending;
    },
  };
}

export const beamWeatherService = createBeamWeatherService();
