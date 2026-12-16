import { expect, type Page } from "./test";
import { clockTest as test } from "./clock";

async function open(page: Page) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/quiet-preferences.html?cssPreferences");
  await expect(page.getByTestId("ready")).toHaveText("true");
  expect(await page.evaluate(() => (window as any).quietPreferences.connected)).toBe(false);
}

async function idle(page: Page, seconds = 8) {
  for (let second = 0; second < seconds; second++) await page.clock.runFor(1000);
}

const writes = (page: Page) => page.evaluate(() => (window as any).quietPreferences.writes);

test("an untouched disconnected client does not keep saving preferences when the server echoes its own user", async ({
  page,
}) => {
  await open(page);
  const counts: number[] = [];
  for (let second = 0; second < 8; second++) {
    await page.clock.runFor(1000);
    counts.push(await page.evaluate(() => (window as any).quietPreferences.writes.length));
  }
  await test
    .info()
    .attach("quiet-preference-write-counts", { body: JSON.stringify(counts), contentType: "application/json" });
  expect(counts).toEqual(Array(8).fill(0));
});

test("local microphone, video and screen-share edits save once and their server echo does not restart saving", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    const p = (window as any).quietPreferences;
    p.setInputVolume(75);
    p.setVideoFrameRate(60);
    p.setScreenQuality("720p");
  });
  await idle(page, 1);
  await expect.poll(async () => (await writes(page)).length).toBe(1);
  const [saved] = await writes(page);
  expect(saved.preferences.livekitAudioConfig.inputVolume).toBe(75);
  expect(saved.preferences.livekitVideoConfig.frameRate).toBe(60);
  expect(saved.preferences.livekitScreenshareConfig.quality).toBe("720p");
  await page.evaluate(() => {
    const p = (window as any).quietPreferences;
    p.setInputVolume(75);
    p.setVideoFrameRate(60);
    p.setScreenQuality("720p");
  });
  await idle(page);
  expect(await writes(page)).toHaveLength(1);
});

test("another session's partial quality preferences update the disconnected client without writing them back", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() =>
    (window as any).quietPreferences.echo({
      livekitAudioConfig: { inputVolume: 68 },
      livekitVideoConfig: { frameRate: 60 },
      livekitScreenshareConfig: { quality: "720p" },
    }),
  );
  await expect.poll(() => page.evaluate(() => (window as any).quietPreferences.audio.inputVolume)).toBe(68);
  await expect.poll(() => page.evaluate(() => (window as any).quietPreferences.video.frameRate)).toBe(60);
  await expect.poll(() => page.evaluate(() => (window as any).quietPreferences.screen.quality)).toBe("720p");
  await idle(page);
  expect(await writes(page)).toHaveLength(0);
});

test("PTT blip preferences save and rehydrate a disabled sound with its volume without echo writes", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => (window as any).quietPreferences.setPttSound(false, 27));
  await idle(page, 1);
  await expect.poll(async () => (await writes(page)).length).toBe(1);
  const [saved] = await writes(page);
  expect(saved.preferences.livekitAudioConfig).toMatchObject({
    pushToTalkSoundEnabled: false,
    pushToTalkSoundVolume: 27,
  });

  // Move away from the local values, then rehydrate the saved configuration.
  await page.evaluate(() =>
    (window as any).quietPreferences.echo({
      livekitAudioConfig: { pushToTalkSoundEnabled: true, pushToTalkSoundVolume: 65 },
    }),
  );
  await expect
    .poll(() => page.evaluate(() => (window as any).quietPreferences.audio))
    .toMatchObject({
      pushToTalkSoundEnabled: true,
      pushToTalkSoundVolume: 65,
    });
  await page.evaluate((preferences) => (window as any).quietPreferences.echo(preferences), saved.preferences);
  await expect
    .poll(() => page.evaluate(() => (window as any).quietPreferences.audio))
    .toMatchObject({
      pushToTalkSoundEnabled: false,
      pushToTalkSoundVolume: 27,
    });
  await idle(page);
  expect(await writes(page)).toHaveLength(1);
});

test("a pending local microphone edit survives a server update to unrelated quality settings", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).quietPreferences.setInputVolume(75));
  await page.evaluate(() =>
    (window as any).quietPreferences.echo({
      livekitAudioConfig: { inputVolume: 20 },
      livekitVideoConfig: { frameRate: 60 },
      beamEnabled: false,
    }),
  );
  await expect.poll(() => page.evaluate(() => (window as any).quietPreferences.audio.inputVolume)).toBe(75);
  await expect.poll(() => page.evaluate(() => (window as any).quietPreferences.video.frameRate)).toBe(60);
  await idle(page);
  const saved = await writes(page);
  expect(saved).toHaveLength(1);
  expect(saved[0].preferences.livekitAudioConfig.inputVolume).toBe(75);
  expect(saved[0].preferences.livekitVideoConfig.frameRate).toBe(60);
  expect(saved[0].preferences.beamEnabled).toBe(false);
});
