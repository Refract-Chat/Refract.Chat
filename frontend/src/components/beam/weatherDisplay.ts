import { beamWeatherSky, hasBeamWind, type BeamWeather } from "@refract-chat/sdk";

export function weatherCondition(weather: BeamWeather): string {
  const sky = beamWeatherSky(weather);
  const labels = {
    clear: weather.weatherCode === 1 ? "Mostly clear" : "Sunny",
    night: weather.weatherCode === 1 ? "Mostly clear night" : "Clear night",
    "partly-cloudy": "Partly cloudy",
    overcast: "Cloudy",
    drizzle: "Drizzle",
    rain: "Rainy",
    ice: "Freezing rain",
    snow: "Snowy",
    fog: "Foggy",
    rime: "Freezing fog",
    storm: "Thunderstorms",
    hail: "Thunderstorms with hail",
    unknown: "Current weather",
  };
  const parts = [labels[sky]];
  if (weather.temperatureC > 35) parts.push("Hot");
  if (weather.temperatureC < 10 && sky !== "snow") parts.push("Cold");
  if (hasBeamWind(weather)) parts.push("Windy");
  return parts.join(" · ");
}

export function weatherTemperature(celsius: number, unit: "celsius" | "fahrenheit" = "celsius") {
  return `${Math.round(unit === "fahrenheit" ? (celsius * 9) / 5 + 32 : celsius)}°${unit === "fahrenheit" ? "F" : "C"}`;
}
