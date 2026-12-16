import assert from "node:assert/strict";
import { beamWeatherMood, type BeamWeather } from "@refract-chat/sdk";
import { createBeamLocationService, createBeamWeatherService, parseBeamWeather } from "../../src/services/beamWeather";

const now = Date.now();
const weather: BeamWeather = {
  location: "Perth",
  observedAt: now,
  temperatureC: 15,
  weatherCode: 61,
  windKmh: 8,
  gustKmh: 12,
  precipitationMm: 0.1,
  isDay: true,
};
const payload = (time = now) => ({
  current: {
    time: time / 1000,
    temperature_2m: 15,
    weather_code: 61,
    wind_speed_10m: 8,
    wind_gusts_10m: 12,
    precipitation: 0.1,
    is_day: 1,
  },
});

describe("Beam weather", () => {
  it("chooses rain for Perth at 15°C, and storms take precedence", () => {
    assert.equal(beamWeatherMood(weather, now), "rainy");
    for (const weatherCode of [95, 96, 97, 99])
      assert.equal(beamWeatherMood({ ...weather, weatherCode, temperatureC: 36 }, now), "stormy");
  });
  it("uses strict temperature thresholds, wind/gust thresholds, and day/night", () => {
    const clear = { ...weather, weatherCode: 0, precipitationMm: 0 };
    for (const [temperatureC, expected] of [
      [35, "sunny"],
      [35.1, "hot"],
      [10, "sunny"],
      [9.9, "cold"],
    ] as const) {
      assert.equal(beamWeatherMood({ ...clear, temperatureC }, now), expected);
    }
    assert.equal(beamWeatherMood({ ...clear, windKmh: 25 }, now), "windy");
    assert.equal(beamWeatherMood({ ...clear, gustKmh: 40 }, now), "windy");
    assert.equal(beamWeatherMood({ ...clear, isDay: false }, now), "greeting");
    assert.equal(beamWeatherMood({ ...clear, weatherCode: 3 }, now), "greeting");
    assert.equal(beamWeatherMood({ ...clear, weatherCode: 71 }, now), "cold");
  });
  it("rejects null/malformed values, stale and future observations", () => {
    assert.deepEqual(parseBeamWeather(payload(), now), weather);
    assert.equal(parseBeamWeather(null, now), null);
    assert.equal(parseBeamWeather({ current: { ...payload().current, temperature_2m: null } }, now), null);
    assert.equal(parseBeamWeather({ current: { ...payload().current, precipitation: -1 } }, now), null);
    assert.equal(parseBeamWeather(payload(now - 31 * 60_000), now), null);
    assert.equal(parseBeamWeather(payload(now + 60_000), now), null);
    assert.equal(beamWeatherMood({ ...weather, observedAt: now - 31 * 60_000 }, now), "greeting");
  });
  it("coalesces concurrent requests and caches for 15 minutes", async () => {
    let clock = now;
    let calls = 0;
    const service = createBeamWeatherService(
      async () => {
        calls++;
        return Response.json(payload(clock));
      },
      () => clock,
    );
    const [first, second] = await Promise.all([service.get(), service.get()]);
    assert.deepEqual(first, second);
    await service.get();
    assert.equal(calls, 1);
    clock += 15 * 60_000;
    await service.get();
    assert.equal(calls, 2);
  });
  it("backs off failures and never serves expired cached weather", async () => {
    let clock = now;
    let calls = 0;
    const service = createBeamWeatherService(
      async () => {
        calls++;
        if (calls === 1) return Response.json(payload());
        throw new Error("offline");
      },
      () => clock,
    );
    assert.deepEqual(await service.get(), weather);
    clock += 15 * 60_000;
    assert.deepEqual(await service.get(), weather);
    await service.get();
    assert.equal(calls, 2);
    clock += 16 * 60_000;
    assert.equal(await service.get(), null);
    assert.equal(calls, 3);
  });
  it("handles a rate limited provider without repeated upstream requests", async () => {
    let calls = 0;
    const service = createBeamWeatherService(
      async () => {
        calls++;
        return new Response(null, { status: 429 });
      },
      () => now,
    );
    assert.equal(await service.get(), null);
    assert.equal(await service.get(), null);
    assert.equal(calls, 1);
  });
  it("filters geocoding results to the chosen country and resolves only provider coordinates", async () => {
    const calls: string[] = [];
    const berlin = {
      id: 2950159,
      name: "Berlin",
      country_code: "DE",
      country: "Germany",
      admin1: "Berlin",
      latitude: 52.52437,
      longitude: 13.41053,
    };
    const perth = {
      id: 2063523,
      name: "Perth",
      country_code: "AU",
      country: "Australia",
      latitude: -31.9523,
      longitude: 115.8613,
    };
    const service = createBeamLocationService(async (input) => {
      calls.push(String(input));
      return Response.json(
        String(input).includes("/v1/get") ? berlin : { results: [berlin, perth, { ...berlin, latitude: 999 }] },
      );
    });
    const [first, second] = await Promise.all([service.search("DE", "Ber"), service.search("DE", "Ber")]);
    assert.deepEqual(first, [
      { id: berlin.id, name: "Berlin", countryCode: "DE", country: "Germany", admin1: "Berlin" },
    ]);
    assert.deepEqual(second, first);
    assert.match(calls[0], /countryCode=DE/);
    assert.equal(calls.length, 1);
    assert.equal((await service.resolve(berlin.id))?.latitude, berlin.latitude);
    assert.equal((await service.resolve(berlin.id))?.longitude, berlin.longitude);
    assert.equal(calls.length, 2);
    assert.equal(await service.resolve(-1), null);
  });
  it("keeps forecasts separate by city and requests the resolved coordinates", async () => {
    const urls: string[] = [];
    const locations = new Map([
      [1, { id: 1, name: "Berlin", countryCode: "DE", country: "Germany", latitude: 52.52, longitude: 13.41 }],
      [2, { id: 2, name: "Tokyo", countryCode: "JP", country: "Japan", latitude: 35.68, longitude: 139.69 }],
    ]);
    const service = createBeamWeatherService(
      async (input) => {
        urls.push(String(input));
        return Response.json(payload());
      },
      () => now,
      async (id) => locations.get(id) ?? null,
    );
    const [berlin, tokyo] = await Promise.all([service.get(1), service.get(2)]);
    assert.equal(berlin?.location, "Berlin");
    assert.equal(tokyo?.location, "Tokyo");
    assert.match(urls[0], /latitude=52.52/);
    assert.match(urls[1], /longitude=139.69/);
    assert.equal((await service.get(1))?.location, "Berlin");
    assert.equal(urls.length, 2);
  });
});
