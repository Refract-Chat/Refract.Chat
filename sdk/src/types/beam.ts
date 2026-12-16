export type BeamMood = "greeting" | "idle" | "sunny" | "rainy" | "stormy" | "windy" | "hot" | "cold";

/** A city returned by Open-Meteo's geocoding API. The ID is resolved again server-side for weather. */
export interface BeamLocation {
  id: number;
  name: string;
  countryCode: string;
  country: string;
  admin1?: string;
}

export interface BeamWeather {
  location: string;
  observedAt: number;
  temperatureC: number;
  weatherCode: number;
  windKmh: number;
  gustKmh: number;
  precipitationMm: number;
  isDay: boolean;
}

export const BEAM_WEATHER_MAX_AGE_MS = 30 * 60_000;

export function isFreshBeamWeather(weather: BeamWeather | null | undefined, now = Date.now()): weather is BeamWeather {
  if (!weather) return false;
  const age = now - weather.observedAt;
  return Number.isFinite(age) && age >= 0 && age <= BEAM_WEATHER_MAX_AGE_MS;
}

/** WMO sky condition. Callers decide whether the observation is fresh enough to display. */
export function beamWeatherSky(weather: BeamWeather) {
  const code = weather.weatherCode;
  if ([96, 99].includes(code)) return "hail";
  if ([95, 97].includes(code)) return "storm";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "snow";
  if ([56, 57, 66, 67].includes(code)) return "ice";
  if ([51, 53, 55].includes(code)) return "drizzle";
  if ([61, 63, 65, 80, 81, 82].includes(code) || weather.precipitationMm > 0) return "rain";
  if (code === 48) return "rime";
  if (code === 45) return "fog";
  if (code === 3) return "overcast";
  if (code === 2) return "partly-cloudy";
  if ([0, 1].includes(code)) return weather.isDay ? "clear" : "night";
  return "unknown";
}

export function hasBeamWind(weather: BeamWeather) {
  return weather.windKmh >= 25 || weather.gustKmh >= 40;
}

/** Precipitation wins over temperature and wind; never claim sunshine at night. */
export function beamWeatherMood(weather?: BeamWeather | null, now = Date.now()): BeamMood {
  if (!isFreshBeamWeather(weather, now)) return "greeting";
  const sky = beamWeatherSky(weather);
  if (sky === "storm" || sky === "hail") return "stormy";
  if (sky === "snow") return "cold";
  if (sky === "rain" || sky === "ice" || sky === "drizzle") return "rainy";
  if (weather.temperatureC > 35) return "hot";
  if (weather.temperatureC < 10) return "cold";
  if (hasBeamWind(weather)) return "windy";
  if (weather.isDay && (sky === "clear" || sky === "partly-cloudy")) return "sunny";
  return "greeting";
}
