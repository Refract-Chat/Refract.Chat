import { expect, test, type Page } from "./test";

async function open(page: Page) {
  await page.goto("/tests/regression/screen-capture.html");
  await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest?.ready)).toBe(true);
}

async function snapshot(page: Page) {
  return page.evaluate(() => (window as any).screenCaptureTest.snapshot());
}

async function start(page: Page, settings: Record<string, unknown> = {}) {
  await page.evaluate((settings) => (window as any).screenCaptureTest.start(settings), settings);
  await expect.poll(async () => (await snapshot(page)).state.sharing).toBe(true);
}

async function openCall(page: Page) {
  await page.goto("/tests/regression/screen-capture.html?cameraFocus");
  await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest?.ready)).toBe(true);
  await page.evaluate(() => (window as any).screenCaptureTest.join(11));
  await expect.poll(async () => (await snapshot(page)).state.channelId).toBe(11);
}

test("camera focus waits for real publication and turning it off clears the pending request", async ({ page }) => {
  await openCall(page);
  await page.evaluate(() => {
    const control = (window as any).screenCaptureTest;
    control.deferNextVideoPublish = true;
    void control.toggleCamera();
  });
  await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest.videoPublishPaused)).toBe(true);
  let result = await snapshot(page);
  expect(result.state.camera).toBe(false);
  expect(result.focus).toBeNull();
  expect(result.publications).toEqual([]);

  await page.evaluate(async () => {
    const control = (window as any).screenCaptureTest;
    control.resumeVideoPublish();
    await control.settle();
  });
  await expect.poll(async () => (await snapshot(page)).state.camera).toBe(true);
  result = await snapshot(page);
  expect(result.focus).toMatchObject({ channelId: 11, kind: "camera", identity: "camera-test-user" });
  expect(result.publications).toEqual([
    { source: "camera", options: { videoEncoding: { maxBitrate: 3_000_000, maxFramerate: 30 } } },
  ]);

  await page.evaluate(() => (window as any).screenCaptureTest.toggleCamera());
  await expect.poll(async () => (await snapshot(page)).state.camera).toBe(false);
  result = await snapshot(page);
  expect(result.focus).toBeNull();
  expect(result.cameraStates).toEqual(["ended"]);
  expect(result.publications).toHaveLength(1);
});

for (const failure of ["denied", "publication"] as const) {
  test(`${failure} camera start does not request channel focus`, async ({ page }) => {
    await openCall(page);
    await page.evaluate(async (failure) => {
      const control = (window as any).screenCaptureTest;
      if (failure === "denied") control.denyNextCamera = true;
      else control.failNextVideoPublish = true;
      await control.toggleCamera();
    }, failure);
    const result = await snapshot(page);
    expect(result.state.camera).toBe(false);
    expect(result.focus).toBeNull();
    expect(result.publications).toEqual([]);
    expect(result.cameraStates).toEqual(failure === "denied" ? [] : ["ended"]);
  });
}

test("leaving a call clears its pending camera focus", async ({ page }) => {
  await openCall(page);
  await page.evaluate(() => (window as any).screenCaptureTest.toggleCamera());
  await expect.poll(async () => (await snapshot(page)).focus?.kind).toBe("camera");
  await page.evaluate(() => (window as any).screenCaptureTest.leave());
  await expect.poll(async () => (await snapshot(page)).state.channelId).toBeNull();
  const result = await snapshot(page);
  expect(result.focus).toBeNull();
  expect(result.state.camera).toBe(false);
  expect(result.cameraStates).toEqual(["ended"]);
});

test("leaving during camera publication discards late focus and releases the camera", async ({ page }) => {
  await openCall(page);
  await page.evaluate(() => {
    const control = (window as any).screenCaptureTest;
    control.deferNextVideoPublish = true;
    void control.toggleCamera();
  });
  await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest.videoPublishPaused)).toBe(true);
  await page.evaluate(async () => {
    const control = (window as any).screenCaptureTest;
    control.leave();
    control.resumeVideoPublish();
    await control.settle();
  });
  const result = await snapshot(page);
  expect(result.focus).toBeNull();
  expect(result.state.camera).toBe(false);
  expect(result.cameraStates).toEqual(["ended"]);
  expect(result.activeSources).toEqual([]);
});

test("screen focus waits for publication, stays unchanged by settings, and clears when sharing stops", async ({
  page,
}) => {
  await openCall(page);
  await page.evaluate(() => {
    const control = (window as any).screenCaptureTest;
    control.deferNextVideoPublish = true;
    void control.start();
  });
  await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest.videoPublishPaused)).toBe(true);
  let result = await snapshot(page);
  expect(result.state.sharing).toBe(false);
  expect(result.focus).toBeNull();

  await page.evaluate(async () => {
    const control = (window as any).screenCaptureTest;
    control.resumeVideoPublish();
    await control.settle();
  });
  await expect.poll(async () => (await snapshot(page)).state.sharing).toBe(true);
  result = await snapshot(page);
  expect(result.focus).toMatchObject({ channelId: 11, kind: "screen", identity: "camera-test-user" });
  const focus = result.focus;
  await page.evaluate(() => (window as any).screenCaptureTest.apply({ quality: "720p", frameRate: 60 }));
  expect((await snapshot(page)).focus).toEqual(focus);

  await page.evaluate(() => (window as any).screenCaptureTest.stop());
  result = await snapshot(page);
  expect(result.state.sharing).toBe(false);
  expect(result.focus).toBeNull();
  expect(result.activeSources).toEqual([]);
  expect(result.captures[0]).toMatchObject({ videoState: "ended", audioState: "ended" });
});

for (const failure of ["cancelled", "video publication", "audio publication"] as const) {
  test(`${failure} screen start does not request channel focus`, async ({ page }) => {
    await openCall(page);
    await page.evaluate(async (failure) => {
      const control = (window as any).screenCaptureTest;
      if (failure === "cancelled") control.cancelNextCapture = true;
      else if (failure === "video publication") control.failNextVideoPublish = true;
      else control.failAudioPublish = true;
      await control.start();
    }, failure);
    const result = await snapshot(page);
    expect(result.state.sharing).toBe(false);
    expect(result.focus).toBeNull();
    expect(result.activeSources).toEqual([]);
    expect(result.captures.every((capture: { videoState: string }) => capture.videoState === "ended")).toBe(true);
  });
}

test("leaving during screen publication discards late focus and releases the capture", async ({ page }) => {
  await openCall(page);
  await page.evaluate(() => {
    const control = (window as any).screenCaptureTest;
    control.deferNextVideoPublish = true;
    void control.start();
  });
  await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest.videoPublishPaused)).toBe(true);
  await page.evaluate(async () => {
    const control = (window as any).screenCaptureTest;
    control.leave();
    control.resumeVideoPublish();
    await control.settle();
  });
  const result = await snapshot(page);
  expect(result.focus).toBeNull();
  expect(result.state.sharing).toBe(false);
  expect(result.activeSources).toEqual([]);
  expect(result.captures[0]).toMatchObject({ videoState: "ended", audioState: "ended" });
});

test("desktop starts in one window-first dialog and only saves the chosen encoding after sharing succeeds", async ({
  page,
}) => {
  await page.goto("/tests/regression/screen-capture.html?desktop");
  const trigger = page.getByRole("button", { name: "Share screen", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Share your screen", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.getByText("Screen Share Settings", { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("tab").first()).toHaveAttribute("aria-selected", "true");
  const choose = async (label: string, value: string) => {
    await dialog.getByRole("combobox", { name: label, exact: true }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  await choose("Quality", "720P");
  await choose("Encoder", "H.264");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
  });
  expect(await page.evaluate(() => (window as any).screenCaptureTest.startedCallbacks)).toBe(0);
  expect((await snapshot(page)).state.settings).toMatchObject({ quality: "1080p", codec: "auto" });
  expect((await snapshot(page)).publications).toEqual([]);

  await trigger.click();
  await expect(dialog.getByRole("combobox", { name: "Quality", exact: true })).toContainText("1080P");
  await choose("Quality", "720P");
  await choose("Frame rate", "60 FPS");
  await choose("Encoder", "H.264");
  await dialog.getByRole("option", { name: "Document", exact: true }).click();
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).state.sharing).toBe(true);
  await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest.startedCallbacks)).toBe(1);
  const result = await snapshot(page);
  expect(result.publications[0]).toEqual({
    source: "screen_share",
    options: {
      name: "screen",
      videoCodec: "h264",
      screenShareEncoding: { maxBitrate: 4_000_000, maxFramerate: 60, priority: "high" },
      degradationPreference: "maintain-framerate",
    },
  });
  expect(result.captures[0].settings).toEqual({ width: 1280, height: 720, frameRate: 60 });
  expect(result.saved).toMatchObject({ quality: "720p", frameRate: 60, codec: "h264" });
  expect(result.failures).toEqual([]);
});

test("a cancelled browser share does not run the navigation callback, but a published share does", async ({ page }) => {
  await openCall(page);
  const trigger = page.getByRole("button", { name: "Share screen", exact: true });
  const confirm = page.getByRole("button", { name: "Start Sharing", exact: true });
  await page.evaluate(() => ((window as any).screenCaptureTest.cancelNextCapture = true));
  await trigger.click();
  await confirm.click();
  await expect(confirm).toHaveCount(0);
  expect((await snapshot(page)).state.sharing).toBe(false);
  expect((await snapshot(page)).focus).toBeNull();
  expect(await page.evaluate(() => (window as any).screenCaptureTest.startedCallbacks)).toBe(0);

  await trigger.click();
  await confirm.click();
  await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest.startedCallbacks)).toBe(1);
  expect((await snapshot(page)).state.sharing).toBe(true);
  expect((await snapshot(page)).focus).toMatchObject({ channelId: 11, kind: "screen" });
});

test("changing codec preserves capture and restores the previous encoder if publication fails", async ({ page }) => {
  await open(page);
  await start(page, { codec: "h264" });
  await page.evaluate(() => (window as any).screenCaptureTest.apply({ codec: "vp8" }));
  let result = await snapshot(page);
  expect(result.requests).toHaveLength(1);
  expect(result.captures[0]).toMatchObject({ videoState: "live", audioState: "live" });
  expect(result.publications.at(-1).options.videoCodec).toBe("vp8");
  expect(result.saved.codec).toBe("vp8");
  await page.evaluate(async () => {
    const control = (window as any).screenCaptureTest;
    control.failNextVideoPublish = true;
    await control.apply({ codec: "h264" });
  });
  result = await snapshot(page);
  expect(result.failures).toEqual(["Codec publication failed"]);
  expect(result.state.settings.codec).toBe("vp8");
  expect(result.saved.codec).toBe("vp8");
  expect(result.publications.at(-1).options.videoCodec).toBe("vp8");
  expect(result.captures[0]).toMatchObject({ videoState: "live", audioState: "live" });
  expect(result.activeSources).toEqual(expect.arrayContaining(["screen_share", "screen_share_audio"]));
});

test("stopping during codec negotiation also removes a late video publication", async ({ page }) => {
  await open(page);
  await start(page);
  const before = await snapshot(page);
  await page.evaluate(() => {
    const control = (window as any).screenCaptureTest;
    control.deferNextVideoPublish = true;
    void control.apply({ codec: "h264" });
  });
  await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest.videoPublishPaused)).toBe(true);
  await page.evaluate(async () => {
    const control = (window as any).screenCaptureTest;
    await control.stop();
    control.resumeVideoPublish();
    await control.settle();
  });
  const result = await snapshot(page);
  expect(result.state.sharing).toBe(false);
  expect(result.activeSources).toEqual([]);
  expect(result.captures[0]).toMatchObject({ videoState: "ended", audioState: "ended" });
  expect(result.state.settings).toEqual(before.state.settings);
  // Default settings may have no saved override; cancellation must preserve that too.
  expect(result.saved).toEqual(before.saved);
  expect(result.failures).toEqual([]);
});

test("1440p60 capture requests window sound and publishes capped stereo screen audio", async ({ page }) => {
  await open(page);
  await start(page, { quality: "1440p", frameRate: 60, audioEnabled: true });
  const result = await snapshot(page);
  expect(result.requests).toEqual([
    {
      // capped as well as asked for, so the browser captures at the chosen size and rate
      video: {
        width: { ideal: 2560, max: 2560 },
        height: { ideal: 1440, max: 2560 },
        frameRate: { ideal: 60, max: 60 },
      },
      audio: { channelCount: { ideal: 2 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: "include",
      windowAudio: "window",
    },
  ]);
  expect(result.publications).toEqual([
    {
      source: "screen_share",
      // the codec is whichever this browser encodes, so it is only checked for presence
      options: expect.objectContaining({
        name: "screen",
        screenShareEncoding: { maxBitrate: 9_000_000, maxFramerate: 60, priority: "high" },
        degradationPreference: "maintain-framerate",
        videoCodec: expect.any(String),
      }),
    },
    {
      source: "screen_share_audio",
      options: { name: "screen_audio", audioPreset: { maxBitrate: 192_000 }, forceStereo: true },
    },
  ]);
  expect(result.captures[0].constraints).toEqual({
    width: { ideal: 2560, max: 2560 },
    height: { ideal: 1440, max: 1440 },
    frameRate: { ideal: 60, max: 60 },
  });
  expect(result.captures[0].hint).toBe("motion");
  expect(result.failures).toEqual([]);
});

test("all stream profiles update capture and encoder without recapturing, with live audio bitrate", async ({
  page,
}) => {
  await open(page);
  await start(page);
  for (const [quality, width, height, bitrates] of [
    ["720p", 1280, 720, [2_500_000, 4_000_000]],
    ["1080p", 1920, 1080, [5_000_000, 8_000_000]],
    ["1440p", 2560, 1440, [8_000_000, 9_000_000]],
  ] as const) {
    for (const [index, frameRate] of [30, 60].entries()) {
      await page.evaluate((settings) => (window as any).screenCaptureTest.apply(settings), {
        quality,
        frameRate,
        audioBitrate: 96_000,
      });
      await expect.poll(async () => (await snapshot(page)).state.settings).toMatchObject({ quality, frameRate });
      const result = await snapshot(page);
      expect(result.requests).toHaveLength(1);
      expect(result.publications).toHaveLength(2);
      expect(result.captures[0].settings).toEqual({ width, height, frameRate });
      expect(result.captures[0].parameters.video.encodings).toEqual([
        { scaleResolutionDownBy: 2, maxBitrate: bitrates[index] / 4, maxFramerate: frameRate },
        { scaleResolutionDownBy: 1, maxBitrate: bitrates[index], maxFramerate: frameRate },
      ]);
      expect(result.captures[0].parameters.audio.encodings).toEqual([{ maxBitrate: 96_000 }]);
      expect(result.captures[0].hint).toBe(frameRate === 60 ? "motion" : "detail");
      expect(result.saved).toEqual(result.state.settings);
      expect(result.failures).toEqual([]);
    }
  }
});

test("failed live encoder update restores the active and saved profile", async ({ page }) => {
  await open(page);
  await start(page);
  const before = await snapshot(page);
  await page.evaluate(async () => {
    const control = (window as any).screenCaptureTest;
    control.failNextEncoding = true;
    await control.apply({ quality: "1440p", frameRate: 60 });
  });
  const after = await snapshot(page);
  expect(after.failures).toEqual(["Encoder rejected settings"]);
  expect(after.state).toEqual(before.state);
  expect(after.saved).toEqual(before.saved);
  expect(after.captures[0].constraints).toEqual(before.captures[0].constraints);
  expect(after.captures[0].parameters).toEqual(before.captures[0].parameters);
  expect(after.captures[0].hint).toBe("detail");
  expect(after.requests).toHaveLength(1);
});

test("ending the captured window stops and unpublishes its video and audio", async ({ page }) => {
  await open(page);
  await start(page);
  await page.evaluate(() => (window as any).screenCaptureTest.endVideo());
  await expect.poll(async () => (await snapshot(page)).state.sharing).toBe(false);
  const result = await snapshot(page);
  expect(result.captures[0]).toMatchObject({ videoState: "ended", audioState: "ended" });
  expect(result.unpublished).toEqual(expect.arrayContaining(["screen_share", "screen_share_audio"]));
});

for (const cancel of ["stop", "leave"] as const) {
  test(`duplicate start opens one picker and ${cancel} discards a late capture`, async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      const control = (window as any).screenCaptureTest;
      control.deferCapture = true;
      void control.start();
      void control.start();
    });
    expect((await snapshot(page)).requests).toHaveLength(1);
    await page.evaluate(async (cancel) => {
      const control = (window as any).screenCaptureTest;
      await control[cancel]();
      control.release();
      await control.settle();
    }, cancel);
    const result = await snapshot(page);
    expect(result.state.sharing).toBe(false);
    expect(result.publications).toEqual([]);
    expect(result.captures).toHaveLength(1);
    expect(result.captures[0]).toMatchObject({ videoState: "ended", audioState: "ended" });
    expect(result.failures).toEqual([]);
  });
}

test("audio publication failure releases the partially published stream", async ({ page }) => {
  await open(page);
  await page.evaluate(async () => {
    const control = (window as any).screenCaptureTest;
    control.failAudioPublish = true;
    await control.start({ quality: "1440p", frameRate: 60 });
  });
  const result = await snapshot(page);
  expect(result.failures).toEqual(["Audio publication failed"]);
  expect(result.state.sharing).toBe(false);
  expect(result.state.settings).toMatchObject({ quality: "1080p", frameRate: 30 });
  expect(result.captures[0]).toMatchObject({ videoState: "ended", audioState: "ended" });
  expect(result.unpublished).toEqual(expect.arrayContaining(["screen_share", "screen_share_audio"]));
});

test("stop releases both captures even when unpublishing rejects", async ({ page }) => {
  await open(page);
  await start(page);
  await page.evaluate(async () => {
    const control = (window as any).screenCaptureTest;
    control.failUnpublish = true;
    await control.stop();
  });
  await expect.poll(async () => (await snapshot(page)).state.sharing).toBe(false);
  const result = await snapshot(page);
  expect(result.captures[0]).toMatchObject({ videoState: "ended", audioState: "ended" });
  expect(result.unpublished).toEqual(expect.arrayContaining(["screen_share", "screen_share_audio"]));
});

test("portrait capture uses portrait bounds and disabling audio excludes all audio requests", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as any).screenCaptureTest.portrait = true;
  });
  await start(page, { quality: "720p", frameRate: 60, audioEnabled: false });
  const result = await snapshot(page);
  expect(result.requests[0]).toMatchObject({ audio: false, systemAudio: "exclude", windowAudio: "exclude" });
  expect(result.publications).toHaveLength(1);
  expect(result.captures[0].constraints).toEqual({
    width: { ideal: 720, max: 720 },
    height: { ideal: 1280, max: 1280 },
    frameRate: { ideal: 60, max: 60 },
  });
  expect(result.state.settings.audioEnabled).toBe(false);
});

test("turning audio off in a running stream stops audio without recapturing video", async ({ page }) => {
  await open(page);
  await start(page);
  await page.evaluate(() => (window as any).screenCaptureTest.apply({ audioEnabled: false }));
  await expect.poll(async () => (await snapshot(page)).state.settings.audioEnabled).toBe(false);
  const result = await snapshot(page);
  expect(result.requests).toHaveLength(1);
  expect(result.captures[0]).toMatchObject({ videoState: "live", audioState: "ended" });
  expect(result.unpublished).toEqual(["screen_share_audio"]);
});

test("a source that supplies no sound records audio as disabled", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as any).screenCaptureTest.omitAudio = true;
  });
  await start(page, { audioEnabled: true });
  await expect.poll(async () => (await snapshot(page)).state.settings.audioEnabled).toBe(false);
  const result = await snapshot(page);
  expect(result.publications).toHaveLength(1);
  expect(result.saved.audioEnabled).toBe(false);
  expect(result.failures).toEqual([]);
});

for (const timing of ["before", "during"] as const) {
  test(`audio ending ${timing} a profile change preserves live video and records sound as disabled`, async ({
    page,
  }) => {
    await open(page);
    await start(page);
    if (timing === "during") {
      await page.evaluate(() => {
        const control = (window as any).screenCaptureTest;
        control.deferNextConstraints = true;
        void control.apply({ quality: "1440p", frameRate: 60 });
      });
      await expect.poll(() => page.evaluate(() => (window as any).screenCaptureTest.constraintsPaused)).toBe(true);
    }
    await page.evaluate(() => (window as any).screenCaptureTest.endAudio());
    await expect.poll(async () => (await snapshot(page)).state.settings.audioEnabled).toBe(false);
    if (timing === "during") {
      await page.evaluate(async () => {
        const control = (window as any).screenCaptureTest;
        control.resumeConstraints();
        await control.settle();
      });
    } else {
      await page.evaluate(() => (window as any).screenCaptureTest.apply({ quality: "1440p", frameRate: 60 }));
    }
    await expect
      .poll(async () => (await snapshot(page)).state.settings)
      .toMatchObject({ quality: "1440p", frameRate: 60, audioEnabled: false });
    const result = await snapshot(page);
    expect(result.state.sharing).toBe(true);
    expect(result.captures[0]).toMatchObject({ videoState: "live", audioState: "ended" });
    expect(result.unpublished).toEqual(["screen_share_audio"]);
    expect(result.requests).toHaveLength(1);
    expect(result.saved.audioEnabled).toBe(false);
    expect(result.failures).toEqual([]);
  });
}

test("changing window feeds the published stream a new source, its sound following the pick", async ({ page }) => {
  await open(page);
  await start(page, { audioEnabled: true });
  const switchSource = () => page.evaluate(() => (window as any).screenCaptureTest.switch());

  // a new window with sound: both tracks keep going, fed by the new capture
  await switchSource();
  let result = await snapshot(page);
  expect(result.requests).toHaveLength(2);
  expect(result.requests[1].audio).toBeTruthy();
  expect(result.publications).toHaveLength(2);
  expect(result.unpublished).toEqual([]);
  expect(result.replaced).toEqual(["video", "audio"]);
  expect([result.captures[0].videoState, result.captures[0].audioState]).toEqual(["ended", "ended"]);
  expect([result.captures[1].videoState, result.captures[1].audioState]).toEqual(["live", "live"]);
  // held to the share's size and frame rate like the first source
  expect(result.captures[1].constraints).toEqual(result.captures[0].constraints);

  // one without sound takes the sound out of the call, the picture stays
  await page.evaluate(() => ((window as any).screenCaptureTest.omitAudio = true));
  await switchSource();
  result = await snapshot(page);
  expect(result.unpublished).toEqual(["screen_share_audio"]);
  expect(result.captures[1].audioState).toBe("ended");
  expect(result.state).toMatchObject({ sharing: true, settings: { audioEnabled: false } });

  // sound was still wanted, so the next window that has some brings it back
  await page.evaluate(() => ((window as any).screenCaptureTest.omitAudio = false));
  await switchSource();
  result = await snapshot(page);
  expect(result.requests[3].audio).toBeTruthy();
  expect(result.publications.at(-1)).toEqual({
    source: "screen_share_audio",
    options: {
      name: "screen_audio",
      source: "screen_share_audio",
      audioPreset: { maxBitrate: 192_000 },
      forceStereo: true,
    },
  });
  expect(result.state).toMatchObject({ sharing: true, settings: { audioEnabled: true } });

  // closing the picker changes nothing
  await page.evaluate(() => ((window as any).screenCaptureTest.cancelNextCapture = true));
  await switchSource();
  result = await snapshot(page);
  expect(result.captures).toHaveLength(4);
  expect(result.captures[3].videoState).toBe("live");
  expect(result.failures).toEqual([]);

  // the browser's own stop on the new source still ends the share
  await page.evaluate(() => (window as any).screenCaptureTest.endVideo());
  await expect.poll(async () => (await snapshot(page)).state.sharing).toBe(false);
});
