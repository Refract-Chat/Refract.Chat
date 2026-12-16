import { beamWeatherSky, hasBeamWind, isFreshBeamWeather, type BeamMood, type BeamWeather } from "@refract-chat/sdk";

export type BeamPose = "boat" | "chair" | "sleep" | "shelter" | "picnic" | "kite" | "telescope" | "lantern";

export function weatherScene(weather: BeamWeather | null | undefined, mood: BeamMood) {
  const reading = isFreshBeamWeather(weather) ? weather : null;
  const sky = reading ? beamWeatherSky(reading) : undefined;
  const night = reading?.isDay === false;
  const wet = sky ? ["rain", "drizzle", "ice", "storm", "hail"].includes(sky) : mood === "rainy" || mood === "stormy";
  const drops =
    sky === "drizzle" ? 4 : sky === "storm" || sky === "hail" || (reading?.precipitationMm ?? 0) >= 3 ? 13 : 9;
  const wind = reading ? hasBeamWind(reading) : mood === "windy";
  const cold = reading ? reading.temperatureC < 10 : mood === "cold";
  const hot = reading ? reading.temperatureC > 35 : mood === "hot";
  const snow = sky === "snow";
  const ice = sky === "ice" || sky === "rime";
  const fog = sky === "rime" || sky === "fog";
  const strongGusts = !!reading && (reading.windKmh >= 45 || reading.gustKmh >= 60);
  const shelter = wet || snow || fog || cold || hot || strongGusts;
  let pose: BeamPose | undefined;
  if (reading) {
    if (shelter) pose = night ? "chair" : "shelter";
    else if (night) pose = sky === "night" && !wind ? "telescope" : "lantern";
    else if (wind) pose = "kite";
    else if (mood === "sunny") pose = "picnic";
    else pose = "boat";
  }
  return { sky, night, wet, drops, wind, cold, hot, snow, ice, fog, pose };
}
