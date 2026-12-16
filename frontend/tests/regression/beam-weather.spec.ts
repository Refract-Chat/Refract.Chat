import { installPausedClock } from "./clock";
import { expect, test } from "./test";

test("clear nights explain wind and temperature reactions and return to calm at their boundaries", async ({ page }) => {
  await page.goto("/tests/regression/beam.html");
  for (const [temperatureC, windKmh, gustKmh, mood, suffix] of [
    [20, 25, 0, "windy", "Windy"],
    [20, 0, 40, "windy", "Windy"],
    [20, 24.9, 39.9, "greeting", ""],
    [35.1, 0, 0, "hot", "Hot"],
    [35, 0, 0, "greeting", ""],
    [9.9, 0, 0, "cold", "Cold"],
    [10, 0, 0, "greeting", ""],
  ] as const) {
    await page.evaluate(
      ({ temperatureC, windKmh, gustKmh }) =>
        (window as any).beamTest.setWeather({
          location: "Lij",
          observedAt: Date.now(),
          temperatureC,
          windKmh,
          gustKmh,
          weatherCode: 0,
          precipitationMm: 0,
          isDay: false,
        }),
      { temperatureC, windKmh, gustKmh },
    );
    const scene = page.getByTestId("beam-scene");
    await expect(scene).toHaveAttribute("data-state", mood);
    await expect(scene).toHaveAttribute("data-sky", "night");
    await expect(scene.locator(".beam-gusts")).toHaveCount(mood === "windy" ? 1 : 0);
    await expect(scene.locator(".beam-sun, .beam-snow, .beam-rain")).toHaveCount(0);
    await expect(page.locator(".beam-weather-condition")).toHaveText(
      "Clear night" + (suffix ? " \u00b7 " + suffix : ""),
    );
  }
});

test("compact weather selects and loads each day and night scene", async ({ page }) => {
  await installPausedClock(page);
  await page.setViewportSize({ width: 1050, height: 550 });
  await page.goto("/tests/regression/beam.html");
  const scene = page.getByTestId("beam-scene");
  await expect(scene).toHaveAttribute("data-compact", "false");
  await page.clock.runFor(60_000);
  for (const [isDay, weatherCode, windKmh, pose] of [
    [true, 0, 4, "picnic"],
    [true, 3, 30, "kite"],
    [true, 3, 4, "boat"],
    [true, 61, 5, "shelter"],
    [true, 99, 30, "shelter"],
    [true, 48, 4, "shelter"],
    [true, 0, 46, "shelter"],
    [false, 3, 30, "lantern"],
    [false, 66, 30, "chair"],
    [false, 0, 3, "telescope"],
    [false, 3, 3, "lantern"],
    [false, 95, 3, "chair"],
  ] as const) {
    await page.evaluate(
      ({ isDay, weatherCode, windKmh }) =>
        (window as any).beamTest.setWeather({
          location: "Perth",
          observedAt: Date.now(),
          temperatureC: 22,
          gustKmh: 5,
          precipitationMm: 0,
          isDay,
          weatherCode,
          windKmh,
        }),
      { isDay, weatherCode, windKmh },
    );
    await expect(scene).toHaveAttribute("data-pose", pose);
    await expect(scene.locator(".beam-gusts")).toHaveCount(windKmh >= 25 ? 1 : 0);
    await expect(scene.locator(".beam-art")).toHaveAttribute(
      "src",
      "/beam/beam-" +
        (({ boat: "seated-boat", chair: "seated-armchair", shelter: "sheltered-chair" } as Record<string, string>)[
          pose
        ] ?? pose) +
        ".webp",
    );
    await expect
      .poll(() => scene.locator(".beam-art").evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
  }
});

test("mixed cold rain keeps wind and breath until the observation expires", async ({ page }) => {
  await installPausedClock(page);
  await page.goto("/tests/regression/beam.html");
  await page.evaluate(() =>
    (window as any).beamTest.setWeather({
      location: "Perth",
      observedAt: Date.now() - 29 * 60_000,
      temperatureC: 5,
      windKmh: 30,
      gustKmh: 55,
      precipitationMm: 2,
      weatherCode: 63,
      isDay: false,
    }),
  );
  const scene = page.getByTestId("beam-scene");
  await expect(scene).toHaveAttribute("data-state", "rainy");
  await expect(page.locator(".beam-weather-condition")).toHaveText("Rainy · Cold · Windy");
  await expect(scene.locator(".beam-gusts, .beam-breath, .beam-rain")).toHaveCount(3);
  await expect(scene.locator(".beam-snow, .beam-sun")).toHaveCount(0);
  await page.clock.runFor(61_000);
  await expect(scene).toHaveAttribute("data-state", "greeting");
  await expect(scene.locator(".beam-art")).toHaveAttribute("src", "/beam/beam-hello-transparent.webp");
  await expect(scene.locator(".beam-gusts, .beam-rain, .beam-breath")).toHaveCount(0);
});

test("pets take four different outings and alternate beds beside Beam", async ({ page }) => {
  for (const pose of ["kite", "lantern", "boat"]) {
    await page.goto("/tests/regression/beam.html?scenes");
    await page.addStyleTag({ content: ".beam-pet-track { animation-play-state: paused !important; }" });
    const scene = page.locator(`[data-pose="${pose}"]`),
      actor = scene.locator(".beam-actors"),
      track = actor.locator(".beam-pet-track");
    const advance = async (from: string, to: string) => {
      await expect(actor).toHaveAttribute("data-phase", from);
      await track.evaluate((el) => el.getAnimations()[0].finish());
      await expect(actor).toHaveAttribute("data-phase", to);
    };
    const actions = new Set<string | null>();
    // The boat rocks as a whole. Measure in hull coordinates, independent of its tilt.
    const trackX = () => track.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
    const sampleDeck = async () => {
      const footprint = await track.evaluate((el) => {
        const motion = el.getAnimations()[0];
        motion.pause();
        const duration = Number(motion.effect!.getTiming().duration);
        // Finishing the track advances the routine. Sample just before touchdown.
        return [0, 0.5, 0.999].map((fraction) => {
          motion.currentTime = fraction * duration;
          const x = new DOMMatrix(getComputedStyle(el).transform).m41;
          return [x, x + el.clientWidth];
        });
      });
      for (const [left, right] of footprint) {
        expect(left).toBeGreaterThanOrEqual(10);
        expect(right).toBeLessThanOrEqual(49);
      }
    };
    for (let i = 0; i < 4; i++) {
      await expect(actor).toHaveAttribute("data-bed", i % 2 === 0 ? "left" : "right");
      const start = await trackX();
      await advance("nap", "wake");
      await advance("wake", "outbound");
      if (pose === "boat") await sampleDeck();
      await advance("outbound", "play");
      actions.add(await actor.getAttribute("data-action"));
      await advance("play", "recover");
      await expect(actor.locator(".beam-pet-curled")).toHaveCSS("opacity", "0");
      await advance("recover", "inbound");
      if (pose === "boat") await sampleDeck();
      await advance("inbound", "rest");
      await expect(actor.locator(".beam-pet")).toHaveCSS("opacity", "1");
      await advance("rest", "settle");
      await advance("settle", "nap");
      expect(Math.abs((await trackX()) - start)).toBe(pose === "boat" ? 12 : 55);
      await expect(actor.locator(".beam-pet-curled")).toHaveCSS("opacity", "1");
    }
    expect([...actions].sort()).toEqual([pose === "boat" ? "balance" : "hop", "look", "paw", "sniff"]);
  }
  const kite = page.locator('[data-pose="kite"]');
  await expect(kite.locator(".beam-kite-rig")).toHaveCSS("animation-name", "beam-kite-bank");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(kite.locator(".beam-kite-rig")).toHaveCSS("animation-name", "none");
  await expect(kite.locator(".beam-pet-track")).toHaveCSS("animation-name", "none");
  await expect(kite.locator(".beam-actors")).toHaveAttribute("data-phase", "nap");
});

test("pet sprite backgrounds use absolute URLs and decode in every compact scene", async ({ page }) => {
  await page.goto("/tests/regression/beam.html?scenes");
  const actors = page.locator(".beam-actors");
  expect(await actors.count()).toBeGreaterThan(0);
  const pets = new Set<string>();
  for (const actor of await actors.all()) {
    const result = await actor.evaluate(async (element) => {
      const value = (element as HTMLElement).style.getPropertyValue("--pet-image");
      const url = value.match(/url\("([^"\n]+)"\)/)?.[1] ?? "";
      const sprite = element.querySelector(".beam-pet-curled")!;
      const background = getComputedStyle(sprite).backgroundImage;
      const image = new Image();
      image.src = url;
      await image.decode();
      return { url, background, width: image.naturalWidth, height: image.naturalHeight };
    });
    // Relative custom-property URLs use the external CSS directory, breaking ./ desktop builds.
    expect(result.url).toMatch(/^https?:\/\//);
    expect(result.background).toBe(`url("${result.url}")`);
    expect(result.width).toBe(320);
    expect(result.height).toBe(320);
    pets.add(result.url.split("/").at(-1)!);
    await expect(actor.locator(".beam-pet-curled")).toBeVisible();
  }
  expect([...pets].sort()).toEqual(["beam-biscuit-poses.webp", "beam-pepper-poses.webp"]);
});
