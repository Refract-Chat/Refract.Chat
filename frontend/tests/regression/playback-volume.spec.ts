import { test, expect, type Page } from "./test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });
const probe = (page: Page, script: string) =>
  page.evaluate<any>(`(async () => { const p = window.playbackProbe; ${script} })()`);
async function open(page: Page) {
  await page.goto("/tests/regression/playback-volume.html");
  await page.waitForFunction(() => (window as any).playbackProbe);
  await probe(page, "await p.start();");
}
const expectFourTimes = (before: number, after: number) => {
  expect(before).toBeGreaterThan(-36);
  expect(before).toBeLessThan(-32);
  expect(after - before).toBeGreaterThan(11.5);
  expect(after - before).toBeLessThan(12.5);
};

test("400% per-person volume boosts a quiet microphone without boosting their soundboard, including users outside members", async ({
  page,
}) => {
  await open(page);
  const [before, after, stream, soundboard] = await probe(
    page,
    `const before = await p.measure("voice");
    p.update({peerVolume:400});
    return [before, await p.measure("voice"), await p.measure("stream"), await p.measure("soundboard")];`,
  );
  expectFourTimes(before, after);
  expect(Math.abs(stream - before)).toBeLessThan(0.5);
  expect(Math.abs(soundboard - before)).toBeLessThan(0.5);
  expect(await probe(page, "return p.elements();")).toEqual(Array(3).fill({ muted: true, volume: 0 }));
});

test("someone calling from the mobile app is heard at their mobile volume, not their desktop boost", async ({
  page,
}) => {
  await open(page);
  const before = await probe(page, 'return await p.measure("voice");');
  // turned right up for their desktop
  await probe(page, "p.update({peerVolume:400});");
  expectFourTimes(before, await probe(page, 'return await p.measure("voice");'));
  expect(Math.abs((await probe(page, 'return await p.measure("soundboard");')) - before)).toBeLessThan(0.5);
  // the same person from their phone: the default, until a mobile volume is set
  await probe(page, 'await p.joinFrom("mobile");');
  expect(Math.abs((await probe(page, 'return await p.measure("voice");')) - before)).toBeLessThan(0.5);
  await probe(page, "p.update({mobilePeerVolume:400});");
  expectFourTimes(before, await probe(page, 'return await p.measure("voice");'));
  expect(Math.abs((await probe(page, 'return await p.measure("soundboard");')) - before)).toBeLessThan(0.5);
  // back on their desktop, the desktop volume is theirs again
  await probe(page, 'p.update({mobilePeerVolume:25}); await p.joinFrom("desktop");');
  expectFourTimes(before, await probe(page, 'return await p.measure("voice");'));
});

test("turning a person down or muting them still lowers their soundboard across reattachment and resubscription", async ({
  page,
}) => {
  await open(page);
  const before = await probe(page, 'return await p.measure("soundboard");');
  await probe(page, "p.update({peerVolume:25});");
  const quieter = await probe(page, 'return await p.measure("soundboard");');
  expect(before - quieter).toBeGreaterThan(11.5);
  expect(before - quieter).toBeLessThan(12.5);

  await probe(
    page,
    'p.update({peerVolume:0});p.reattach();p.resubscribe("soundboard");' +
      'p.senderMute("soundboard",true);p.senderMute("soundboard",false);',
  );
  expect(await probe(page, 'return p.enabled("soundboard");')).toBe(false);
  expect(await probe(page, 'return await p.measure("soundboard",0);')).toBeLessThan(-110);

  await probe(
    page,
    'p.update({peerVolume:400});p.reattach();p.resubscribe("soundboard");' +
      'p.senderMute("soundboard",true);p.senderMute("soundboard",false);',
  );
  expect(await probe(page, 'return p.enabled("soundboard");')).toBe(true);
  expect(Math.abs((await probe(page, 'return await p.measure("soundboard");')) - before)).toBeLessThan(0.5);

  await probe(page, 'p.update({mobilePeerVolume:25});await p.joinFrom("mobile");');
  expect(Math.abs((await probe(page, 'return await p.measure("soundboard");')) - quieter)).toBeLessThan(0.5);
});

test("soundboard and output controls still scale clips when the person's microphone is boosted", async ({ page }) => {
  await open(page);
  const before = await probe(page, 'return await p.measure("soundboard");');
  await probe(page, "p.update({peerVolume:400,soundboardVolume:25});");
  const quieter = await probe(page, 'return await p.measure("soundboard");');
  expect(before - quieter).toBeGreaterThan(11.5);
  expect(before - quieter).toBeLessThan(12.5);
  await probe(page, "p.update({outputVolume:400});");
  expect(Math.abs((await probe(page, 'return await p.measure("soundboard");')) - quieter)).toBeLessThan(0.5);
  await probe(page, "p.update({soundboardVolume:100});");
  expect(Math.abs((await probe(page, 'return await p.measure("soundboard");')) - before)).toBeLessThan(0.5);
});

test("global output caps saved boosts at 100% and attenuates all incoming sources through real gain nodes", async ({
  page,
}) => {
  await open(page);
  const before = await probe(page, 'return await p.measure("voice");');
  await probe(page, "p.update({outputVolume:400});");
  for (const source of ["voice", "stream", "soundboard"]) {
    expect(Math.abs((await probe(page, `return await p.measure("${source}");`)) - before)).toBeLessThan(0.5);
  }
  await probe(page, "p.update({outputVolume:25});");
  for (const source of ["voice", "stream", "soundboard"]) {
    const attenuation = before - (await probe(page, `return await p.measure("${source}");`));
    expect(attenuation).toBeGreaterThan(11.5);
    expect(attenuation).toBeLessThan(12.5);
  }
  expect(await probe(page, "return p.bounds();")).toEqual({ max: 400, excessive: 400, invalid: 100 });
});

test("global voice and stream levels cap at 100% while a stream's own boost reaches 400%", async ({ page }) => {
  await open(page);
  const before = await probe(page, 'return await p.measure("voice");');
  await probe(page, "p.update({voiceVolume:400});");
  expect(Math.abs((await probe(page, 'return await p.measure("voice");')) - before)).toBeLessThan(0.5);
  expect(Math.abs((await probe(page, 'return await p.measure("stream");')) - before)).toBeLessThan(0.5);
  await probe(page, "p.update({voiceVolume:100,streamVolume:400});");
  expect(Math.abs((await probe(page, 'return await p.measure("stream");')) - before)).toBeLessThan(0.5);
  expect(Math.abs((await probe(page, 'return await p.measure("voice");')) - before)).toBeLessThan(0.5);
  await probe(page, "p.update({streamVolume:100,sharerVolume:400});");
  expectFourTimes(before, await probe(page, 'return await p.measure("stream");'));
});

test("deafening silences boosted audio across reattachment and undeafening restores its level", async ({ page }) => {
  await open(page);
  await probe(page, "p.update({peerVolume:400,sharerVolume:400});");
  const before = await probe(page, 'return await p.measure("voice");');
  await probe(page, "p.update({isDeafened:true});p.reattach();");
  for (const source of ["voice", "stream", "soundboard"]) {
    expect(await probe(page, `return p.enabled("${source}");`)).toBe(false);
    expect(await probe(page, `return await p.measure("${source}",0);`)).toBeLessThan(-110);
  }
  await probe(page, 'p.resubscribe("voice");p.senderMute("voice",true);p.senderMute("voice",false);');
  expect(await probe(page, 'return p.enabled("voice");')).toBe(false);
  expect(await probe(page, 'return await p.measure("voice",0);')).toBeLessThan(-110);
  await probe(page, "p.update({isDeafened:false});");
  expect(Math.abs((await probe(page, 'return await p.measure("voice");')) - before)).toBeLessThan(0.5);
  await probe(page, "p.update({peerVolume:0,sharerVolume:0});p.reattach();");
  expect(await probe(page, 'return await p.measure("voice");')).toBeLessThan(-110);
  expect(await probe(page, 'return await p.measure("stream");')).toBeLessThan(-110);
  await probe(page, 'p.senderMute("voice",true);p.update({peerVolume:100});');
  expect(await probe(page, 'return p.enabled("voice");')).toBe(false);
  await probe(page, 'p.senderMute("voice",false);');
  expect(await probe(page, 'return p.enabled("voice");')).toBe(true);
});

test("soundboard playback signals its sender only until the clip ends, is stopped, or leaves", async ({ page }) => {
  await page.goto("/tests/regression/playback-volume.html");
  await page.waitForFunction(() => (window as any).playbackProbe);
  await probe(page, "await p.soundboard.play();");
  expect(await probe(page, "return p.soundboard.state();")).toEqual({ playing: 1, muted: false, ended: false });
  await expect
    .poll(() => probe(page, "return p.soundboard.state();"))
    .toEqual({
      playing: null,
      muted: true,
      ended: false,
    });
  await probe(page, "await p.soundboard.play(); p.soundboard.stop();");
  await expect
    .poll(() => probe(page, "return p.soundboard.state();"))
    .toEqual({
      playing: null,
      muted: true,
      ended: false,
    });
  await probe(page, "await p.soundboard.play(); p.soundboard.detach();");
  await expect.poll(() => probe(page, "return p.soundboard.state().ended;")).toBe(true);
  expect(await probe(page, "return p.soundboard.state().playing;")).toBeNull();
});

test("a failed soundboard replacement does not leave the sender marked as playing", async ({ page }) => {
  await page.route("**/missing-sound.wav", (route) => route.fulfill({ status: 404 }));
  await page.goto("/tests/regression/playback-volume.html");
  await page.waitForFunction(() => (window as any).playbackProbe);
  await probe(page, "await p.soundboard.play();");
  const error = await probe(
    page,
    'try { await p.soundboard.play("/missing-sound.wav"); } catch (error) { return error.message; }',
  );
  expect(error).toContain("Couldn't download");
  await expect
    .poll(() => probe(page, "return p.soundboard.state();"))
    .toEqual({
      playing: null,
      muted: true,
      ended: false,
    });
});

test("clips with abrupt waveform edges fade at their start, end and interruption", async ({ page }) => {
  await page.goto("/tests/regression/playback-volume.html");
  await page.waitForFunction(() => (window as any).playbackProbe);
  for (const interrupted of [false, true]) {
    const samples = await probe(page, `return p.clipEnvelope(${interrupted});`);
    expect(samples.peak).toBeCloseTo(0.25, 3);
    expect(samples.first).toBe(0);
    expect(samples.last).toBe(0);
    // An un-faded edge jumps by 0.25 in one sample. The 5 ms ramp spreads it
    // over 240 samples instead, both for the sender and the local monitor.
    expect(samples.maxJump).toBeLessThan(0.002);
  }
  const tiny = await probe(page, "return p.clipEnvelope(false, 0.002);");
  expect(tiny.peak).toBeCloseTo(0.25, 2);
  expect(tiny.maxJump).toBeLessThan(0.006);
});

test("an interrupted clip finishing its fade cannot mute the replacement clip", async ({ page }) => {
  await page.goto("/tests/regression/playback-volume.html");
  await page.waitForFunction(() => (window as any).playbackProbe);
  await probe(page, "await p.soundboard.play(); await p.soundboard.play(); await p.soundboard.settle();");
  expect(await probe(page, "return p.soundboard.state();")).toEqual({ playing: 1, muted: false, ended: false });
  await probe(page, "p.soundboard.stop();");
  await expect.poll(() => probe(page, "return p.soundboard.state().muted;")).toBe(true);
});
