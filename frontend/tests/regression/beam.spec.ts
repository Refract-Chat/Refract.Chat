import { expect, test, type Page } from "./test";
import { installPausedClock } from "./clock";

async function openBeam(page: Page, query = "") {
  await installPausedClock(page);
  await page.goto(`/tests/regression/beam.html${query}`);
  await page.getByRole("button", { name: "Focus target" }).focus();
}
async function showBeam(page: Page) {
  await page.clock.runFor(1600);
  await expect(page.getByRole("button", { name: "Say hello to Beam" })).toBeVisible();
}

test("Beam stays present while typing, in dialogs and calls, and keeps the introduction in short windows", async ({
  page,
}) => {
  await openBeam(page);
  await showBeam(page);
  await page.getByRole("textbox", { name: "Message" }).focus();
  await page.clock.runFor(10_000);
  await expect(page.getByTestId("beam-scene")).toBeVisible();
  await page.evaluate(() => (window as any).beamTest.setDialog(true));
  await page.getByRole("button", { name: "Focus target" }).focus();
  await page.clock.runFor(10_000);
  await expect(page.getByTestId("beam-scene")).toBeVisible();
  await page.evaluate(() => {
    (window as any).beamTest.setDialog(false);
    (window as any).beamTest.setPaused(true);
  });
  await page.clock.runFor(10_000);
  await expect(page.getByTestId("beam-scene")).toBeVisible();
  await page.evaluate(() => {
    (window as any).beamTest.setPaused(false);
    (window as any).beamTest.setActive(false);
  });
  await page.clock.runFor(10_000);
  await expect(page.getByTestId("beam-scene")).toHaveCount(0);
  await page.setViewportSize({ width: 600, height: 800 });
  await page.evaluate(() => (window as any).beamTest.setActive(true));
  await page.clock.runFor(10_000);
  await expect(page.getByTestId("beam-scene")).toBeVisible();
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "false");
  await page.setViewportSize({ width: 1280, height: 800 });
  await showBeam(page);
  await page.evaluate(() => (window as any).beamTest.setEnabled(false));
  await page.clock.runFor(8 * 60_000);
  await expect(page.getByTestId("beam-scene")).toHaveCount(0);
});

test("Beam stays out, compacts after a minute, and keeps weather state", async ({ page }) => {
  await openBeam(page);
  await page.evaluate(() =>
    (window as any).beamTest.setWeather({ weatherCode: 95, observedAt: Date.now() - 31 * 60_000 }),
  );
  await showBeam(page);
  await expect(page.getByTestId("beam-scene")).toHaveAttribute("data-state", "greeting");
  await page.evaluate(() => (window as any).beamTest.setWeather({ weatherCode: 95, observedAt: Date.now() }));
  await expect(page.getByTestId("beam-scene")).toHaveAttribute("data-state", "stormy");
  await page.clock.runFor(6000);
  await expect(page.getByTestId("beam-scene")).toBeVisible();
  await page.clock.runFor(60_000);
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "true");
  await expect(page.getByTestId("beam-scene")).toBeVisible();
});

test("a growing member list scrolls without shortening the introduction", async ({ page }) => {
  await openBeam(page);
  await showBeam(page);
  await page.evaluate(() => (window as any).beamTest.setMemberCount(35));
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "false");
  const list = page.locator("[data-beam-member-list]");
  expect(await list.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
  const listBox = (await list.boundingBox())!;
  const beamBox = (await page.locator(".beam-dock").boundingBox())!;
  expect(listBox.y + listBox.height).toBeLessThanOrEqual(beamBox.y + 1);
  await page.clock.runFor(58_000);
  await page.evaluate(() => (window as any).beamTest.setMounted(false));
  await page.evaluate(() => (window as any).beamTest.setMounted(true));
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "false");
  await page.clock.runFor(500);
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "true");
});

const conditions = [
  { mood: "sunny", code: 0, temperature: 23, wind: 5, animation: "beam-bask" },
  { mood: "rainy", code: 61, temperature: 15, wind: 5, animation: "beam-huddle" },
  { mood: "stormy", code: 95, temperature: 15, wind: 35, animation: "beam-flinch" },
  { mood: "windy", code: 3, temperature: 22, wind: 30, animation: "beam-wind" },
  { mood: "hot", code: 0, temperature: 36, wind: 5, animation: "beam-droop" },
  { mood: "cold", code: 3, temperature: 9, wind: 5, animation: "beam-shiver" },
];

async function mockChangingWeather(page: Page) {
  let requests = 0;
  await page.route("**/api/v1/instance/beam-weather**", async (route) => {
    requests++;
    await route.fulfill({
      json: {
        success: true,
        weather: {
          location: "Perth",
          observedAt: await page.evaluate(() => Date.now()),
          temperatureC: requests === 2 ? 8 : 23,
          weatherCode: requests === 1 ? 0 : requests === 2 ? 95 : 0,
          windKmh: 5,
          gustKmh: 5,
          precipitationMm: requests === 2 ? 2 : 0,
          isDay: requests === 1,
        },
      },
    });
  });
  return () => requests;
}

test("collapsed Beam is flush with the voice corner, preserves his minute and stays out of text chats", async ({
  page,
}) => {
  const requests = await mockChangingWeather(page);
  await openBeam(page, "?sidebar&cssPreferences&voice");
  await showBeam(page);
  await page.clock.runFor(20_000);
  await page.evaluate(() => (window as any).beamTest.setSidebarOpen(false));
  const dock = page.locator(".beam-dock");
  await expect(dock).toHaveAttribute("data-floating", "true");
  await expect(dock).toHaveAttribute("data-compact", "false");
  await expect(page.locator(".beam-body")).toHaveCSS("animation-name", "beam-bask");
  const box = (await dock.boundingBox())!;
  const channel = (await page.locator("[data-beam-channel]").boundingBox())!;
  expect(channel.x + channel.width - box.x - box.width).toBeCloseTo(0, 0);
  expect(channel.y + channel.height - box.y - box.height).toBeCloseTo(0, 0);
  await page.clock.runFor(20_000);
  await page.evaluate(() => (window as any).beamTest.setSidebarOpen(true));
  await expect(dock).toHaveAttribute("data-floating", "false");
  await expect(dock).toHaveAttribute("data-compact", "false");
  await page.evaluate(() => (window as any).beamTest.setSidebarOpen(false));
  await page.clock.runFor(20_000);
  await expect(dock).toHaveAttribute("data-compact", "true");
  expect(requests()).toBe(1);
  // Still connected to voice, but viewing a text channel: no floating companion or polling.
  await page.evaluate(() => (window as any).beamTest.setIsVoice(false));
  await expect(dock).toHaveCount(0);
  await page.clock.runFor(16 * 60_000);
  expect(requests()).toBe(1);
  await page.evaluate(() => (window as any).beamTest.setIsVoice(true));
  await expect(dock).toHaveAttribute("data-compact", "true");
  await page.getByRole("button", { name: "Dismiss Beam for 30 minutes" }).click();
  await page.evaluate(() => (window as any).beamTest.setSidebarOpen(true));
  await expect(dock).toHaveCount(0);
});

test("returning after the compact deadline and resizing a floating Beam update immediately", async ({ page }) => {
  await openBeam(page);
  await showBeam(page);
  await page.evaluate(() => (window as any).beamTest.setSidebarOpen(false));
  await page.setViewportSize({ width: 1280, height: 550 });
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "false");
  await expect(page.getByTestId("beam-scene")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "false");
  await page.evaluate(() => (window as any).beamTest.setActive(false));
  await page.clock.runFor(61_000);
  await page.evaluate(() => (window as any).beamTest.setActive(true));
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "true");
});

for (const collapsed of [false, true]) {
  test(`15-minute refresh replaces weather scenery and day/night pose with sidebar ${collapsed ? "closed" : "open"}`, async ({
    page,
  }) => {
    const requests = await mockChangingWeather(page);
    await openBeam(page, "?sidebar&cssPreferences");
    await showBeam(page);
    await expect.poll(requests).toBe(1);
    await expect(page.getByTestId("beam-scene")).toHaveAttribute("data-sky", "clear");
    if (collapsed) await page.evaluate(() => (window as any).beamTest.setSidebarOpen(false));
    await page.clock.runFor(61_000);
    await expect(page.getByTestId("beam-scene")).toHaveAttribute("data-pose", "picnic");
    await page.clock.runFor(14 * 60_000);
    await expect.poll(requests).toBe(2);
    const scene = page.getByTestId("beam-scene");
    await expect(scene).toHaveAttribute("data-state", "stormy");
    await expect(scene).toHaveAttribute("data-sky", "storm");
    await expect(scene).toHaveAttribute("data-pose", "chair");
    await expect(scene.locator(".beam-art")).toHaveAttribute("src", "/beam/beam-seated-armchair.webp");
    await expect(scene.locator(".beam-sun")).toHaveCount(0);
    await expect(scene.locator(".beam-lightning")).toBeVisible();
    await expect(page.getByLabel("Beam weather")).toContainText("8°C");
    await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "true");
    await page.clock.runFor(15 * 60_000);
    await expect.poll(requests).toBe(3);
    await expect(scene).toHaveAttribute("data-sky", "night");
    await expect(scene).toHaveAttribute("data-pose", "telescope");
    await expect(scene.locator(".beam-lightning")).toHaveCount(0);
    await expect(scene.locator(".beam-rain")).toHaveCount(0);
    await expect(scene.locator(".beam-moon")).toBeVisible();
  });
}

test("weather refreshes every 15 minutes and an outage falls back without request spam", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/v1/instance/beam-weather", async (route) => {
    requests++;
    await route.fulfill({
      json: {
        success: true,
        weather:
          requests === 1
            ? {
                location: "Perth",
                observedAt: await page.evaluate(() => Date.now()),
                temperatureC: 15,
                weatherCode: 61,
                windKmh: 5,
                gustKmh: 5,
                precipitationMm: 0.1,
                isDay: true,
              }
            : null,
      },
    });
  });
  await openBeam(page, "?weather");
  await expect.poll(() => requests).toBe(1);
  await showBeam(page);
  await expect(page.getByTestId("beam-scene")).toHaveAttribute("data-state", "rainy");
  await page.clock.runFor(15 * 60_000);
  await expect.poll(() => requests).toBe(2);
  await page.clock.runFor(30_000);
  expect(requests).toBe(2);
  await page.clock.runFor(31_000);
  await expect.poll(() => requests).toBe(3);
});

test("switching cities fetches that city's weather without reusing Perth's reading", async ({ page }) => {
  const requested: string[] = [];
  await page.route("**/api/v1/instance/beam-weather**", async (route) => {
    const city = new URL(route.request().url()).searchParams.get("locationId");
    requested.push(city ?? "Perth");
    await route.fulfill({
      json: {
        success: true,
        weather: {
          location: city ? "Berlin" : "Perth",
          observedAt: await page.evaluate(() => Date.now()),
          temperatureC: city ? 23 : 15,
          weatherCode: city ? 0 : 61,
          windKmh: 5,
          gustKmh: 5,
          precipitationMm: city ? 0 : 0.1,
          isDay: true,
        },
      },
    });
  });
  await openBeam(page, "?weather");
  await showBeam(page);
  await expect(page.getByTestId("beam-scene")).toHaveAttribute("data-state", "rainy");
  await page.evaluate(() => (window as any).beamTest.setLocationId(2950159));
  await expect.poll(() => requested).toEqual(["Perth", "2950159"]);
  await page.clock.runFor(400);
  await expect(page.getByTestId("beam-scene")).toHaveAttribute("data-state", "sunny");
  await expect(page.getByRole("button", { name: "Say hello to Beam" })).toHaveAttribute("title", /Berlin · 23°C/);
});

test("closing settings after changing city reopens Beam full-size with fresh city weather", async ({ page }) => {
  let berlinRequests = 0;
  let releaseRefresh!: () => void;
  const refreshReady = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  await page.route("**/api/v1/instance/beam-weather**", async (route) => {
    const berlin = new URL(route.request().url()).searchParams.get("locationId") === "2950159";
    if (berlin && ++berlinRequests === 2) await refreshReady;
    await route.fulfill({
      json: {
        success: true,
        weather: {
          location: berlin ? "Berlin" : "Perth",
          observedAt: await page.evaluate(() => Date.now()),
          temperatureC: berlin ? 23 : 15,
          weatherCode: berlin ? 0 : 61,
          windKmh: 5,
          gustKmh: 5,
          precipitationMm: berlin ? 0 : 0.1,
          isDay: true,
        },
      },
    });
  });
  await openBeam(page, "?weather");
  await showBeam(page);
  await page.clock.runFor(61_000);
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "true");
  await page.evaluate(() => (window as any).beamTest.setLocationId(2950159));
  await expect.poll(() => berlinRequests).toBe(1);
  await expect(page.getByTestId("beam-scene")).toHaveAttribute("data-state", "sunny");
  await page.evaluate(() => {
    window.dispatchEvent(new Event("beam-city-changed"));
    window.dispatchEvent(new Event("beam-weather-refresh"));
  });
  await expect.poll(() => berlinRequests).toBe(2);
  await expect(page.locator(".beam-dock")).toHaveCount(0);
  releaseRefresh();
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "false");
  await expect(page.getByLabel("Beam weather")).toContainText("Berlin");
  await expect(page.getByLabel("Beam weather")).toContainText("Sunny");
  await expect(page.getByLabel("Beam weather")).toContainText("23°C");
  await page.clock.runFor(61_000);
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "true");
  await expect(page.getByLabel("Beam weather")).toContainText("23°C");
  await expect(page.getByLabel("Beam weather")).not.toContainText("Berlin");
});

test("Appearance saves a provider city beside Beam's on/off control", async ({ page }) => {
  const saves: any[] = [];
  await page.route("**/api/v1/instance/beam-locations**", async (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("countryCode")).toBe("DE");
    expect(url.searchParams.get("name")).toBe("Berlin");
    await route.fulfill({
      json: {
        success: true,
        locations: [{ id: 2950159, name: "Berlin", admin1: "State of Berlin", countryCode: "DE", country: "Germany" }],
      },
    });
  });
  await page.route("**/api/v1/user/preferences", async (route) => {
    saves.push(route.request().postDataJSON().preferences);
    await route.fulfill({ json: { success: true } });
  });
  await page.goto("/tests/regression/beam.html?settings&cssPreferences");
  await page.getByRole("button", { name: "Beam weather country" }).click();
  await page.getByRole("option", { name: "Germany" }).click();
  await page.getByRole("textbox", { name: "City" }).fill("Berlin");
  await page.getByRole("button", { name: /Berlin, State of Berlin · Germany/ }).click();
  await expect(page.getByText("Current city: Berlin, State of Berlin, Germany")).toBeVisible();
  await page.getByRole("button", { name: "°F Fahrenheit" }).click();
  await page.getByRole("switch", { name: "Beam companion" }).click();
  await expect(page.getByRole("switch", { name: "Beam companion" })).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => saves.at(-1)?.beamLocation?.id).toBe(2950159);
  await expect.poll(() => saves.at(-1)?.beamEnabled).toBe(false);
  expect(saves.at(-1)?.beamTemperatureUnit).toBe("fahrenheit");
});

test("weather is checked before appearing and dismissing Beam snoozes him for 30 minutes", async ({ page }) => {
  let requests = 0;
  let release!: () => void;
  const responseReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/instance/beam-weather**", async (route) => {
    requests++;
    if (requests === 1) await responseReady;
    await route.fulfill({
      json: {
        success: true,
        weather: {
          location: "Perth",
          observedAt: await page.evaluate(() => Date.now()),
          temperatureC: 15,
          weatherCode: 3,
          windKmh: 5,
          gustKmh: 5,
          precipitationMm: 0,
          isDay: true,
        },
      },
    });
  });
  await openBeam(page, "?weather&fahrenheit");
  await expect.poll(() => requests).toBe(1);
  await page.clock.runFor(2000);
  await expect(page.getByTestId("beam-scene")).toHaveCount(0);
  const response = page.waitForResponse("**/api/v1/instance/beam-weather");
  release();
  await response;
  await page.clock.runFor(500);
  await expect(page.getByLabel("Beam weather")).toContainText("Perth");
  await expect(page.getByLabel("Beam weather")).toContainText("Cloudy");
  await expect(page.getByLabel("Beam weather")).toContainText("59°F");
  await page.getByRole("button", { name: "Dismiss Beam for 30 minutes" }).click();
  await page.evaluate(() => (window as any).beamTest.setDialog(true));
  await page.evaluate(() => window.dispatchEvent(new Event("beam-weather-refresh")));
  await expect.poll(() => requests).toBe(2);
  await page.clock.runFor(2000);
  await expect(page.getByTestId("beam-scene")).toHaveCount(0);
  await page.evaluate(() => (window as any).beamTest.setDialog(false));
  await page.getByRole("button", { name: "Focus target" }).focus();
  await page.clock.runFor(500);
  await expect(page.getByTestId("beam-scene")).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Focus target" }).focus();
  await expect.poll(() => requests).toBe(3);
  await page.clock.runFor(500);
  await expect(page.getByTestId("beam-scene")).toHaveCount(0);
  await page.clock.runFor(30 * 60_000);
  await expect(page.getByTestId("beam-scene")).toBeVisible();
  await expect(page.locator(".beam-dock")).toHaveAttribute("data-compact", "false");
});

test("all weather effects respect reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/tests/regression/beam.html?gallery");
  for (const condition of conditions) {
    const scene = page.locator(`[data-state="${condition.mood}"]`);
    await expect(scene).toHaveAttribute("data-still", "true");
    await expect(scene.locator(".beam-body")).toHaveCSS("animation-name", "none");
  }
  await expect(page.locator(".beam-lightning")).toBeHidden();
  await expect(page.locator(".beam-snow")).toBeHidden();
  await expect(page.locator(".beam-rain")).toHaveCount(0);
});

for (const [status, code, message] of [
  [429, "rate_limited", "Too many city searches"],
  [401, "unauthorized", "Your session has expired"],
  [502, "location_provider_unavailable", "The server could not reach the city search service"],
] as const) {
  test(`city search explains ${code} and supports retry`, async ({ page }) => {
    let fail = true;
    await page.route("**/api/v1/instance/beam-locations**", async (route) => {
      await route.fulfill(
        fail
          ? { status, json: { success: false, error: { code } } }
          : {
              json: {
                success: true,
                locations: [{ id: 2063523, name: "Perth", country: "Australia", countryCode: "AU" }],
              },
            },
      );
    });
    await page.goto("/tests/regression/beam.html?settings&cssPreferences");
    await page.getByRole("textbox", { name: "City" }).fill("Perth");
    await expect(page.getByRole("status")).toContainText(message);
    fail = false;
    await page.getByRole("button", { name: "Retry city search" }).click();
    await expect(page.getByRole("button", { name: "Perth · Australia" })).toBeVisible();
  });
}
