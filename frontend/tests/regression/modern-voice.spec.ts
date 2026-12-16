import { expect, test } from "./test";

for (const call of [
  { name: "server voice", channelId: 11, serverId: 1, query: "", fromChannel: 30 },
  { name: "private", channelId: 30, serverId: null, query: "&privateCall=30", fromChannel: 31 },
]) {
  test(`turning on a webcam opens its ${call.name} call and shows the hosted camera`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/tests/regression/shell.html?voice&review&cameraFocus${call.query}`);
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
    await page.evaluate((channelId) => (window as any).shellHarness.select(channelId), call.fromChannel);
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(call.fromChannel);
    const controls = page.getByRole("region", { name: "Persistent call controls" });
    const more = controls.getByRole("button", { name: "More call controls", exact: true });
    if (await more.isVisible()) await more.click();
    await controls.getByRole("button", { name: "Turn camera on", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(call.channelId);
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedServerId)).toBe(call.serverId);
    const camera = page.locator('[data-stage-source="camera"]');
    await expect(camera.locator('video[data-video-identity="local"]')).toBeVisible();
    await expect(controls.getByRole("button", { name: "Turn camera off", exact: true })).toBeVisible();

    // Turning the camera off from another page must leave the reader on that page.
    await page
      .getByRole("navigation", { name: "Main navigation", exact: true })
      .getByRole("button", { name: "Home", exact: true })
      .click();
    await controls.getByRole("button", { name: "Turn camera off", exact: true }).click();
    await expect(controls.getByRole("button", { name: "Turn camera on", exact: true })).toBeVisible();
    await expect(page.getByLabel("Find a server")).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(null);
  });
}

for (const split of [
  { name: "its call already on the right", query: "&privateCall=30", main: 31, right: 30, person: "Alice", call: 30 },
  { name: "its collapsed call on the right", query: "&privateCall=30", main: 31, right: 30, person: "Alice", call: 30 },
  { name: "another conversation on the right", query: "", main: 30, right: 31, person: "Nora", call: 11 },
]) {
  test(`starting a webcam replaces only the left pane with ${split.name}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/tests/regression/shell.html?voice&review&cameraFocus${split.query}`);
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
    await page.evaluate((channelId) => (window as any).shellHarness.select(channelId), split.main);
    const primary = page.getByRole("region", { name: "Main conversation", exact: true });
    const secondary = page.getByRole("region", { name: "Second conversation", exact: true });
    await expect(primary.getByText(`Message ${split.main * 100}`, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Split view", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Open in split view" })
      .getByRole("button", { name: split.person, exact: true })
      .click();
    await expect(secondary.getByText(`Message ${split.right * 100}`, { exact: true })).toBeVisible();
    if (split.right === split.call) await expect(secondary.locator("[data-call-stage]")).toBeVisible();
    const rightCollapsed = split.name.includes("collapsed");
    if (rightCollapsed) {
      await secondary.getByRole("button", { name: "Collapse call view", exact: true }).click();
      await expect(secondary.getByRole("button", { name: "Expand call view", exact: true })).toBeVisible();
    }
    const rightComposer = secondary.locator('[contenteditable="true"]');
    await rightComposer.fill("Keep this conversation and draft on the right");
    await rightComposer.evaluate((node) => {
      (window as any).retainedRightComposer = node;
    });
    const resizer = page.getByRole("separator", { name: "Resize conversations", exact: true });
    await resizer.press("ArrowLeft");
    await expect(resizer).toHaveAttribute("aria-valuenow", "45");

    const controls = page.getByRole("region", { name: "Persistent call controls" });
    const more = controls.getByRole("button", { name: "More call controls", exact: true });
    if (await more.isVisible()) await more.click();
    await controls.getByRole("button", { name: "Turn camera on", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(split.call);
    const camera = primary.locator('[data-stage-source="camera"] video[data-video-identity="local"]');
    await expect(camera).toBeVisible();
    await page.evaluate(async () => {
      for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
    });
    await expect(camera).toBeVisible();
    await expect(secondary.getByText(`Message ${split.right * 100}`, { exact: true })).toBeVisible();
    await expect(rightComposer).toHaveText("Keep this conversation and draft on the right");
    expect(await rightComposer.evaluate((node) => node === (window as any).retainedRightComposer)).toBe(true);
    await expect(resizer).toHaveAttribute("aria-valuenow", "45");
    await expect(secondary.locator('[data-stage-source="camera"] video[data-video-identity="local"]')).toHaveCount(0);
    if (rightCollapsed) {
      await expect(secondary.getByRole("button", { name: "Expand call view", exact: true })).toBeVisible();
      await expect(secondary.locator("[data-call-stage]")).toHaveCount(0);
    }
  });
}

test("starting a webcam expands the current private call after its stage was collapsed", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/regression/shell.html?voice&review&cameraFocus&privateCall=30");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.evaluate(() => (window as any).shellHarness.select(30));
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  await primary.getByRole("button", { name: "Collapse call view", exact: true }).click();
  await expect(primary.getByRole("button", { name: "Expand call view", exact: true })).toBeVisible();
  await expect(primary.locator("[data-call-stage]")).toHaveCount(0);
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  const more = controls.getByRole("button", { name: "More call controls", exact: true });
  if (await more.isVisible()) await more.click();
  await controls.getByRole("button", { name: "Turn camera on", exact: true }).click();
  await expect(primary.getByRole("button", { name: "Collapse call view", exact: true })).toBeVisible();
  await expect(primary.locator('[data-stage-source="camera"] video[data-video-identity="local"]')).toBeVisible();
  expect(await page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
});

test("a camera thumbnail expands a collapsed private call and shows that camera large", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/regression/shell.html?voice&review&cameraFocus&privateCall=30");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page.evaluate(() => {
    const harness = (window as any).shellHarness;
    harness.select(30);
    harness.stream.cameras(["first"]);
  });
  const primary = page.getByRole("region", { name: "Main conversation", exact: true });
  await primary.getByRole("button", { name: "Collapse call view", exact: true }).click();
  await expect(primary.getByRole("button", { name: "Expand call view", exact: true })).toBeVisible();
  await expect(primary.locator("[data-call-stage]")).toHaveCount(0);
  const thumbnail = primary.getByRole("button", { name: "First's profile", exact: true });
  await expect(thumbnail.locator('video[data-video-identity="first"]')).toBeVisible();
  await thumbnail.click();
  await expect(primary.getByRole("button", { name: "Collapse call view", exact: true })).toBeVisible();
  await expect(primary.locator('[data-stage-source="camera"] video[data-video-identity="first"]')).toBeVisible();
  expect(await page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(30);
});

test("a refused webcam start keeps the current page and leaves the camera off", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/regression/shell.html?voice&review&cameraFocus");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await expect(page.getByLabel("Find a server")).toBeVisible();
  await page.evaluate(() => (window as any).shellHarness.camera.refuseNext());
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  const more = controls.getByRole("button", { name: "More call controls", exact: true });
  if (await more.isVisible()) await more.click();
  await controls.getByRole("button", { name: "Turn camera on", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness.camera.attempts)).toEqual([true]);
  await page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
  });
  await expect(controls.getByRole("button", { name: "Turn camera on", exact: true })).toBeVisible();
  await expect(page.getByLabel("Find a server")).toBeVisible();
  expect(await page.evaluate(() => (window as any).shellHarness.selectedChannelId)).toBe(null);
  await expect(page.locator('[data-stage-source="camera"]')).toHaveCount(0);
});

test("connecting shows the orbit's skeleton, with the orb where the call will put it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/regression/modern-voice.html");
  const orb = page.locator(".modern-orbit-orb");
  await expect(orb).toBeVisible();
  const connected = (await orb.boundingBox())!;

  await page.evaluate(() => (window as any).modernVoiceTest.connecting(true));
  await expect(page.getByRole("status").filter({ hasText: "Connecting…" })).toBeVisible();
  await expect(page.locator(".call-connecting-seat")).toHaveCount(4);
  expect(await orb.boundingBox()).toEqual(connected);
});

test("voice orbit follows speaking, respects both motion preferences and hidden webcams", async ({ page }) => {
  await page.goto("/tests/regression/modern-voice.html");
  await expect(page.getByRole("region", { name: "The sofa call" })).toBeVisible();
  await expect(page.locator(".modern-voice-heading, .modern-voice-status, .modern-voice-controls")).toHaveCount(0);
  const logo = page.locator(".modern-orbit-centre").getByRole("img", { name: "Refract", exact: true });
  await expect(logo).toBeVisible();
  await expect(logo).toHaveAttribute("src", /\/brand\/standard\/icon-256\.png$/);
  await expect.poll(() => logo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(256);
  await expect(logo).toHaveCSS("width", "66px");
  // the channel's name sits under the orb, which stays at the orbit's centre
  const channelName = page.locator(".modern-orbit-centre .modern-orbit-channel");
  await expect(channelName).toHaveText("The sofa");
  const orb = (await page.locator(".modern-orbit-orb").boundingBox())!;
  const nameBox = (await channelName.boundingBox())!;
  expect(nameBox.y).toBeGreaterThan(orb.y + orb.height);
  expect(Math.abs(nameBox.x + nameBox.width / 2 - (orb.x + orb.width / 2))).toBeLessThan(1);
  const orbit = (await page.locator(".modern-voice-orbit").boundingBox())!;
  expect(Math.abs(orb.y + orb.height / 2 - (orbit.y + orbit.height / 2))).toBeLessThan(2);
  const peer = page.locator('[data-orbit-person][data-call-user-id="2"]');
  // voice knows them as maya.k; the orbit and the call bar use their nickname in the call's server
  await expect(peer).toHaveAccessibleName("Maya, Speaking");
  await expect(peer.locator('[data-voice-status="speaking"]')).toBeVisible();
  const quiet = page.locator('[data-orbit-person][data-call-user-id="3"]');
  await expect(quiet.locator('[data-voice-status="muted"]')).toBeVisible();
  await expect(page.locator("[data-orbit-person] .modern-orbit-state")).toHaveText(["", "", ""]);
  await expect(page.locator('[data-orbit-person][data-call-user-id="1"]')).toHaveAccessibleName("You, Listening");
  await page.evaluate(() => (window as any).modernVoiceTest.soundboard("quiet", true));
  await expect(quiet).toHaveAccessibleName("Jules, Muted, Playing soundboard");
  await expect(quiet.locator('[data-voice-status="soundboard"]')).toBeVisible();
  await expect(quiet.locator(".modern-orbit-state")).toHaveText("");
  await expect(quiet.locator('[data-voice-status="speaking"]')).toHaveCount(0);
  await page.evaluate(() => (window as any).modernVoiceTest.soundboard("quiet", false));
  await expect(quiet.locator('[data-voice-status="soundboard"]')).toHaveCount(0);
  // the call bar shows each person as an avatar, you first; their names are on its titles
  const callBar = page.getByRole("region", { name: "Persistent call controls" });
  await expect(callBar.locator(".modern-call-peer")).toHaveCount(3);
  await expect(callBar.locator(".modern-call-peer").first()).toHaveAttribute("title", "You");
  await expect(callBar.locator('.modern-call-peer[title="Maya"]')).toHaveCount(1);
  await expect(callBar.locator('.modern-call-peer[title="Jules"]')).toHaveCount(1);
  const frames = () =>
    peer.evaluate(async (element) => {
      const first = (element as HTMLElement).style.left;
      for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return [first, (element as HTMLElement).style.left];
    });
  const moving = await frames();
  expect(moving[0]).not.toBe(moving[1]);
  const core = page.locator(".modern-orbit-orb");
  const glowAnimations = () =>
    core.evaluate((element) => [
      getComputedStyle(element, "::before").animationName,
      getComputedStyle(element, "::after").animationName,
      getComputedStyle(element.querySelector(".modern-orbit-energy")!, "::before").animationName,
    ]);
  await expect.poll(glowAnimations).toEqual(["modern-orb-breathe", "modern-orb-flow", "modern-orb-flow"]);
  const speakingShadow = await core.evaluate((element) => getComputedStyle(element).boxShadow);
  await page.evaluate(() => (window as any).modernVoiceTest.speaking("peer", false));
  await expect.poll(glowAnimations).toEqual(["none", "none", "none"]);
  await expect.poll(() => core.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe(speakingShadow);
  await page.evaluate(() => (window as any).modernVoiceTest.speaking("peer", true));
  await expect.poll(glowAnimations).toEqual(["modern-orb-breathe", "modern-orb-flow", "modern-orb-flow"]);
  await page.evaluate(() => (window as any).modernVoiceTest.motion(false));
  await expect(page.locator(".modern-shell")).toHaveAttribute("data-animations", "false");
  await expect.poll(glowAnimations).toEqual(["none", "none", "none"]);
  const disabled = await frames();
  expect(disabled[0]).toBe(disabled[1]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => (window as any).modernVoiceTest.motion(true));
  await expect.poll(glowAnimations).toEqual(["none", "none", "none"]);
  const reduced = await frames();
  expect(reduced[0]).toBe(reduced[1]);
  // A tall desktop stage must keep a flattened orbit, including its actual people.
  await page.setViewportSize({ width: 740, height: 1100 });
  await expect
    .poll(async () => {
      const positions = await page.locator("[data-orbit-person]").evaluateAll((cards) =>
        cards.map((card) => ({
          x: Number.parseFloat((card as HTMLElement).style.left),
          y: Number.parseFloat((card as HTMLElement).style.top),
        })),
      );
      const span = (axis: "x" | "y") =>
        Math.max(...positions.map((point) => point[axis])) - Math.min(...positions.map((point) => point[axis]));
      return span("y") / span("x");
    })
    .toBeLessThan(0.55);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(logo).toBeVisible();
  await expect(logo).toHaveCSS("width", "48px");
});

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
]) {
  test(`orbit status icons do not shift portraits or names at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/tests/regression/modern-voice.html");
    const peer = page.locator('[data-orbit-person][data-call-user-id="2"]');
    const speakingIcon = peer.locator('[data-voice-status="speaking"]');
    await expect(speakingIcon).toBeVisible();
    await page.evaluate(() => (window as any).modernVoiceTest.motion(false));
    await expect(page.locator(".modern-shell")).toHaveAttribute("data-animations", "false");
    const layout = () =>
      peer.evaluate(async (card) => {
        // Allow React, layout and the orbit's ResizeObserver to settle after each status change.
        for (let frame = 0; frame < 2; frame++)
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        return [card, card.querySelector(".modern-orbit-portrait")!, card.querySelector(":scope > strong")!].map(
          (element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return { x, y, width, height };
          },
        );
      });
    const speakingLayout = await layout();
    await page.evaluate(() => (window as any).modernVoiceTest.speaking("peer", false));
    await expect(speakingIcon).toHaveCount(0);
    expect(await layout()).toEqual(speakingLayout);
    await page.evaluate(() => (window as any).modernVoiceTest.speaking("peer", true));
    await expect(speakingIcon).toBeVisible();
    expect(await layout()).toEqual(speakingLayout);
  });
}

test("orbit light waits half a second and refracts into a spectrum", async ({ page }) => {
  await page.goto("/tests/regression/modern-voice.html");
  const result = await page.evaluate(async () => {
    const { createOrbitLight } = (window as any).modernVoiceTest;
    const canvas = document.createElement("canvas");
    const portrait = document.createElement("span");
    const originalRandom = Math.random;
    try {
      // Fixed direction and velocity make the portrait crossing repeatable.
      Math.random = () => 0;
      const light = createOrbitLight(canvas);
      light.resize(800, 600, 30);
      const angle = Math.PI * (3 - Math.sqrt(5)) - 0.16;
      const targets = [
        {
          element: portrait,
          x: 400 + Math.cos(angle) * 120,
          y: 300 + Math.sin(angle) * 120,
          width: 60,
          height: 60,
        },
      ];
      const pixels = () => canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let frame = 0; frame < 8; frame++) light.paint(0.05, true, targets);
      const blankBeforeInterval = !pixels().some((value) => value > 0);
      for (let frame = 8; frame < 30; frame++) light.paint(0.05, true, targets);
      const spectrum = { red: false, green: false, blue: false };
      const image = pixels();
      for (let index = 0; index < image.length; index += 4) {
        const red = image[index];
        const green = image[index + 1];
        const blue = image[index + 2];
        const alpha = image[index + 3];
        if (alpha < 30) continue;
        spectrum.red ||= red > 150 && red > green * 1.5 && red > blue * 1.3;
        spectrum.green ||= green > 150 && green > red * 1.3 && green > blue * 1.2;
        spectrum.blue ||= blue > 150 && blue > red * 1.5 && blue > green * 1.4;
      }
      light.clear();
      return {
        blankBeforeInterval,
        spectrum,
        cleared: !pixels().some((value) => value > 0) && !portrait.hasAttribute("data-orbit-lit"),
      };
    } finally {
      Math.random = originalRandom;
    }
  });
  expect(result).toEqual({
    blankBeforeInterval: true,
    spectrum: { red: true, green: true, blue: true },
    cleared: true,
  });
});

test("a camera shows in the orbit, large when clicked, unless this viewer hid it", async ({ page }) => {
  await page.goto("/tests/regression/modern-voice.html");
  const orbit = page.locator(".modern-voice-orbit");
  const peer = page.locator('[data-orbit-person][data-call-user-id="2"]');
  // held still, to be clicked
  await page.evaluate(() => (window as any).modernVoiceTest.motion(false));
  await page.evaluate(() => (window as any).modernVoiceTest.peerCamera(true));
  await expect(peer).toHaveAccessibleName("Maya, Speaking, Camera on");
  await expect(peer.locator(".modern-orbit-state .lucide-video")).toBeVisible();
  await expect(peer.locator(".modern-orbit-state")).toHaveText("");
  // the room keeps its orbit, the camera in place of their picture
  await expect(orbit).toBeVisible();
  await expect(peer.locator('[data-camera-identity="peer"]')).toHaveCount(1);
  await peer.click();
  await expect(orbit).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Maya's camera" }).locator('[data-camera-identity="peer"]')).toHaveCount(
    1,
  );
  await page.getByRole("button", { name: "Back to the bottom bar", exact: true }).click();
  await expect(orbit).toBeVisible();
  // hiding their webcam is this viewer's own choice
  await page.evaluate(() => (window as any).modernVoiceTest.hideCamera(true));
  await expect(peer.locator("[data-camera-identity]")).toHaveCount(0);
  await page.evaluate(() => (window as any).modernVoiceTest.hideCamera(false));
  await expect(peer.locator('[data-camera-identity="peer"]')).toHaveCount(1);
});

test("everyone is placed on the orbit again when it comes back, or when React replaces their card", async ({
  page,
}) => {
  await page.route("https://activity.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Game</title>" }),
  );
  await page.goto("/tests/regression/modern-voice.html");
  const people = page.locator("[data-orbit-person]");
  // unplaced cards keep the stylesheet's corner-at-the-centre, all stacked on one spot
  const expectPlaced = async () => {
    await expect(people).toHaveCount(3);
    const boxes = await people.evaluateAll((cards) =>
      cards.map((card) => {
        const { left, top } = card.getBoundingClientRect();
        return { inline: (card as HTMLElement).style.left, left, top };
      }),
    );
    for (const box of boxes) expect(box.inline).not.toBe("");
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1)) expect(Math.hypot(a.left - b.left, a.top - b.top)).toBeGreaterThan(40);
  };
  await expectPlaced();
  const session = (participantIds: number[]) => ({
    id: "session-11",
    channelId: 11,
    activity: {
      id: 1,
      name: "Game",
      url: "https://activity.example.test/game",
      description: null,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    },
    startedBy: 2,
    startedAt: 0,
    participantIds,
  });
  // an activity takes the stage as a tile, the people beneath it; ending it brings back a new orbit element
  const activity = page.getByRole("group", { name: "Game activity" });
  // the page is ActivityHost's, shown in the tile's slot
  const activityFrame = activity.locator("[data-activity-slot] iframe[data-activity-frame]");
  await page.evaluate((next) => (window as any).modernVoiceTest.activity(next), session([1, 2]));
  await expect(activity.locator("[data-activity-slot]")).toBeVisible();
  await expect(activityFrame).toBeVisible();
  await expect(people).toHaveCount(0);
  await expect(page.locator("[data-call-people] [data-call-user-id]")).toHaveCount(3);
  // returning to orbit keeps a joined activity's page alive, ready to show again
  await activityFrame.evaluate((frame) => {
    (window as any).orbitActivityFrame = frame;
  });
  await page.getByRole("button", { name: "Back to orbit", exact: true }).click();
  await expectPlaced();
  await expect(people.locator('[data-voice-status="activity"]')).toHaveCount(2);
  await expect(page.locator('[data-orbit-person][data-call-user-id="2"]')).toHaveAccessibleName(
    "Maya, Speaking, In the activity",
  );
  await expect(page.locator('[data-orbit-person][data-call-user-id="3"] [data-voice-status="activity"]')).toHaveCount(
    0,
  );
  await expect(people.locator(".modern-orbit-state")).toHaveText(["", "", ""]);
  const hiddenFrame = page.locator("[data-stage-source='activity'] [data-activity-slot] iframe");
  await expect(hiddenFrame).toHaveCount(1);
  await expect(hiddenFrame).toBeHidden();
  expect(await hiddenFrame.evaluate((frame) => frame === (window as any).orbitActivityFrame)).toBe(true);
  await page.getByRole("button", { name: "Show Game activity", exact: true }).click();
  await expect(activityFrame).toBeVisible();
  expect(await activityFrame.evaluate((frame) => frame === (window as any).orbitActivityFrame)).toBe(true);
  await expect(people).toHaveCount(0);
  await page.evaluate(() => (window as any).modernVoiceTest.activity(null));
  await expectPlaced();
  await expect(people.locator('[data-voice-status="activity"]')).toHaveCount(0);
  // someone else's activity is a tile too, offering to join it
  await page.evaluate((next) => (window as any).modernVoiceTest.activity(next), session([2]));
  await expect(activity.getByRole("button", { name: "Join", exact: true })).toBeVisible();
  await expect(people).toHaveCount(0);
  await page.evaluate(() => (window as any).modernVoiceTest.activity(null));
  await expectPlaced();
  // still: no animation frame will come along to place a card React swaps out
  await page.evaluate(() => (window as any).modernVoiceTest.motion(false));
  await page.evaluate(() => (window as any).modernVoiceTest.knowJules(false));
  await expect(page.locator('[data-orbit-person][aria-label="Jules, Muted"]')).not.toHaveAttribute("data-call-user-id");
  await expectPlaced();
  await page.evaluate(() => (window as any).modernVoiceTest.knowJules(true));
  await expect(page.locator('[data-orbit-person][aria-label="Jules, Muted"]')).toHaveAttribute(
    "data-call-user-id",
    "3",
  );
  await expectPlaced();
});

test("Fusion call controls act on the room and the dock anchor follows viewport changes", async ({ page }) => {
  // a roomy window gets the full panel: media, then the call, then its title at the bottom
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto("/tests/regression/modern-voice.html");
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  await expect(controls).toHaveAttribute("data-call-size", "full");
  await expect(controls.getByRole("button", { name: "More call controls" })).toHaveCount(0);
  await expect(controls.getByRole("button", { name: "Share screen", exact: true })).toBeVisible();
  await expect(controls.getByRole("button", { name: "Activities", exact: true })).toBeVisible();
  await expect(controls.getByRole("button", { name: "Voice settings", exact: true })).toHaveCount(0);
  const summary = controls.getByRole("button", { name: "Return to The sofa", exact: true });
  const media = (await controls.getByRole("group", { name: "Media" }).boundingBox())!;
  const call = (await controls.getByRole("group", { name: "Call", exact: true }).boundingBox())!;
  const titleBox = (await summary.boundingBox())!;
  expect(media.y + media.height).toBeLessThanOrEqual(call.y);
  expect(call.y + call.height).toBeLessThanOrEqual(titleBox.y);
  const panel = (await controls.boundingBox())!;
  expect(panel.y + panel.height - (titleBox.y + titleBox.height)).toBeLessThan(10);
  // leave takes half the row: the room the drawer's toggle has when compact
  const leave = (await controls.getByRole("button", { name: "Disconnect", exact: true }).boundingBox())!;
  expect(leave.width).toBeCloseTo((call.width - 3) / 2, 0);
  // the ping sits at the title row's right edge once the bridge has a reading
  const ping = controls.locator(".modern-call-ping");
  await expect(ping).toHaveCount(0);
  await page.evaluate(() => (window as any).modernVoiceTest.ping(42));
  await expect(ping).toHaveText("42 ms");
  await expect(ping).toHaveAttribute("data-quality", "good");
  const pingBox = (await ping.boundingBox())!;
  const rowBox = (await controls.locator(".modern-call-title").boundingBox())!;
  expect(rowBox.x + rowBox.width - (pingBox.x + pingBox.width)).toBeLessThan(12);
  await page.evaluate(() => (window as any).modernVoiceTest.ping(320));
  await expect(ping).toHaveAttribute("data-quality", "poor");
  await page.evaluate(() => (window as any).modernVoiceTest.ping(null));
  await expect(ping).toHaveCount(0);
  // while sharing, end stream is a full-width row under the other media
  await page.evaluate(() => (window as any).modernVoiceTest.share(true));
  const ownOrbit = page.locator('[data-orbit-person][data-call-user-id="1"]');
  await expect(ownOrbit.locator(".modern-orbit-state .lucide-monitor")).toBeVisible();
  await expect(ownOrbit).toHaveAccessibleName("You, Listening, Sharing screen");
  const endStream = controls.getByRole("button", { name: "End stream", exact: true });
  const endBox = (await endStream.boundingBox())!;
  expect(endBox.width).toBeCloseTo(call.width, 0);
  const soundboard = (await controls.getByRole("button", { name: "Soundboard", exact: true }).boundingBox())!;
  expect(endBox.y).toBeGreaterThan(soundboard.y + soundboard.height);
  const callNow = (await controls.getByRole("group", { name: "Call", exact: true }).boundingBox())!;
  expect(callNow.y - (endBox.y + endBox.height)).toBeCloseTo(3, 0);
  await endStream.click();
  await expect(endStream).toHaveCount(0);
  await expect(controls.getByRole("button", { name: "Soundboard", exact: true })).toBeDisabled();
  await controls.getByRole("button", { name: "Mute microphone", exact: true }).click();
  await expect(controls.getByRole("button", { name: "Unmute microphone", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await controls.getByRole("button", { name: "Deafen", exact: true }).click();
  await expect(ownOrbit.locator('[data-voice-status="deafened"]')).toBeVisible();
  await expect(ownOrbit.locator(".modern-orbit-state")).toHaveText("");
  await expect(controls.getByRole("button", { name: "Undeafen", exact: true })).toHaveAttribute("aria-pressed", "true");
  await controls.getByRole("button", { name: "Turn camera on", exact: true }).click();
  await expect(controls.getByRole("button", { name: "Turn camera off", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const bar = page.getByRole("region", { name: "Persistent call controls" });
  await bar.getByRole("button", { name: /^Return to / }).click();
  const before = (await bar.boundingBox())!;
  const reservedHeight = await page
    .locator(".modern-shell")
    .evaluate((element) => Number.parseFloat((element as HTMLElement).style.getPropertyValue("--fusion-call-height")));
  expect(reservedHeight).toBeCloseTo(before.height, 1);
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(bar.getByRole("button", { name: "Unmute microphone", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(bar.getByRole("button", { name: "More call controls" })).toHaveCount(0);
  const after = (await bar.boundingBox())!;
  expect(after.y).not.toBe(before.y);
  // CSS can move the panel before the resize event updates its stored anchor.
  await expect
    .poll(async () => {
      const anchor = await page.evaluate(() => (window as any).modernVoiceTest.anchor());
      return Math.round(anchor.rect?.top);
    })
    .toBe(Math.round(after.y));
  await bar.getByRole("button", { name: "Disconnect", exact: true }).click();
  const actions = await page.evaluate(() => (window as any).modernVoiceTest.snapshot().actions);
  // Successful camera navigation is covered by fusion-voice-sidebar with the
  // production focus pipeline; this stub records only the camera action.
  expect(actions).toEqual([["stop-share"], ["microphone"], ["deafen"], ["camera"], ["open", 11], ["leave"]]);
});

test("call controls keep clicks after approaching across a covered channel or focusing it", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/tests/regression/modern-voice.html");
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  await expect(controls).toHaveAttribute("data-call-size", "compact");
  const panel = (await controls.boundingBox())!;
  await page.evaluate((box) => {
    const channel = document.createElement("button");
    channel.type = "button";
    channel.textContent = "Covered channel";
    channel.dataset.clicks = "0";
    Object.assign(channel.style, {
      position: "fixed",
      zIndex: "44",
      left: `${box.x}px`,
      top: `${box.y - 160}px`,
      width: `${box.width + 40}px`,
      height: `${box.height + 160}px`,
    });
    channel.addEventListener("click", () => {
      channel.dataset.clicks = String(Number(channel.dataset.clicks) + 1);
    });
    document.body.append(channel);
  }, panel);
  const channel = page.getByRole("button", { name: "Covered channel", exact: true });
  const clickControl = async (name: string) => {
    const button = (await controls.getByRole("button", { name, exact: true }).boundingBox())!;
    // Approach along the exposed part of the channel, which overlaps the
    // whole panel. Coordinate clicks must not be rescued by locator retries.
    await page.mouse.move(panel.x + panel.width + 20, button.y + button.height / 2);
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await expect(channel).toHaveAttribute("data-clicks", "0");
  };

  await clickControl("Mute microphone");
  await expect(controls.getByRole("button", { name: "Unmute microphone", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await clickControl("Deafen");
  await expect(controls.getByRole("button", { name: "Undeafen", exact: true })).toHaveAttribute("aria-pressed", "true");
  await clickControl("More call controls");
  await expect(controls.getByRole("button", { name: "Fewer call controls", exact: true })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await clickControl("Soundboard");
  await expect(controls.getByRole("button", { name: "Soundboard", exact: true })).toBeDisabled();

  // A press on the panel's padding while a covered channel has focus stays on the panel.
  const expanded = (await controls.boundingBox())!;
  await page.mouse.move(expanded.x + 2, expanded.y + expanded.height / 2);
  await channel.focus();
  await page.mouse.down();
  await page.mouse.up();
  await expect(channel).toHaveAttribute("data-clicks", "0");
  expect(await page.evaluate(() => (window as any).modernVoiceTest.snapshot().actions)).toEqual([
    ["microphone"],
    ["deafen"],
  ]);
});

test("a windowed or small screen gets the compact call panel, its media in a drawer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/tests/regression/modern-voice.html");
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  await expect(controls).toHaveAttribute("data-call-size", "compact");
  // slim rows: the call, its title, and the people's avatars under the title
  expect((await controls.boundingBox())!.height).toBeLessThan(110);
  const more = controls.getByRole("button", { name: "More call controls", exact: true });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(controls.getByRole("button", { name: /^Turn camera/ })).toBeHidden();
  await expect(controls.getByRole("button", { name: "Mute microphone", exact: true })).toBeVisible();
  await expect(controls.getByRole("button", { name: "Disconnect", exact: true })).toBeVisible();
  // sharing shows on the toggle while the drawer is shut
  await page.evaluate(() => (window as any).modernVoiceTest.share(true));
  await expect(more.locator(".modern-call-live-dot")).toHaveCount(1);

  await more.click();
  const fewer = controls.getByRole("button", { name: "Fewer call controls", exact: true });
  await expect(fewer).toHaveAttribute("aria-expanded", "true");
  const drawer = (await controls.getByRole("group", { name: "Media" }).boundingBox())!;
  const call = (await controls.getByRole("group", { name: "Call", exact: true }).boundingBox())!;
  // the drawer opens upwards, over the call's row, from a panel still anchored at the bottom
  expect(drawer.y + drawer.height).toBeLessThanOrEqual(call.y);
  await expect(controls.getByRole("button", { name: "End stream", exact: true })).toBeVisible();
  await controls.getByRole("button", { name: "Turn camera on", exact: true }).click();
  await expect(controls.getByRole("button", { name: "Turn camera off", exact: true })).toBeVisible();
  await fewer.click();
  await expect(controls.getByRole("button", { name: /^Turn camera/ })).toBeHidden();

  // the size can be chosen, from the panel's own submenu, and is kept on this device
  await controls.click({ button: "right" });
  // the panel's options are not loose in the call's menu
  await expect(page.getByRole("menuitemradio", { name: "Full", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Call panel", exact: true }).hover();
  // its lock first, apart from the sizes
  await expect(page.getByRole("menu").last().getByRole("menuitem").first()).toHaveText("Lock where it is");
  await expect(page.getByRole("menu").last().getByRole("menuitemradio")).toHaveText([
    "Size to fit the window",
    "Compact",
    "Full",
  ]);
  await page.getByRole("menuitemradio", { name: "Full", exact: true }).click();
  await expect(controls).toHaveAttribute("data-call-size", "full");
  await page.reload();
  await expect(page.getByRole("region", { name: "Persistent call controls" })).toHaveAttribute(
    "data-call-size",
    "full",
  );
  await page.getByRole("region", { name: "Persistent call controls" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Call panel", exact: true }).hover();
  await page.getByRole("menuitemradio", { name: "Size to fit the window", exact: true }).click();
  await expect(page.getByRole("region", { name: "Persistent call controls" })).toHaveAttribute(
    "data-call-size",
    "compact",
  );
});

test("the call panel's grip drags it out to float, and back to its corner to dock", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/tests/regression/modern-voice.html");
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  const shell = page.locator(".modern-shell");
  const title = controls.getByRole("button", { name: "Return to The sofa", exact: true });
  const grip = controls.getByRole("button", { name: "Move call panel", exact: true });
  await expect(controls).toHaveAttribute("data-call-docked", "true");
  const docked = (await controls.boundingBox())!;

  const box = (await grip.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 380, box.y + box.height / 2 - 260, { steps: 6 });
  // where it would dock is shown while it moves
  await expect(page.locator("[data-call-slot]")).toHaveAttribute("data-visible", "true");
  await page.mouse.up();
  await expect(controls).toHaveAttribute("data-call-docked", "false");
  await expect(shell).toHaveAttribute("data-call-docked", "false");
  await expect(page.locator("[data-call-slot]")).not.toHaveAttribute("data-visible", "true");
  const floating = (await controls.boundingBox())!;
  expect(Math.round(floating.x - docked.x)).toBe(380);
  expect(Math.round(floating.y - docked.y)).toBe(-260);
  // dragging is not a click: the call was not opened
  expect(await page.evaluate(() => (window as any).modernVoiceTest.snapshot().actions)).toEqual([]);
  // the anchor the stream player docks to follows it
  const anchor = await page.evaluate(() => (window as any).modernVoiceTest.anchor());
  expect(Math.round(anchor.rect.left)).toBe(Math.round(floating.x));

  // kept where it was put, on this device
  await page.reload();
  await expect(controls).toHaveAttribute("data-call-docked", "false");
  expect(Math.round((await controls.boundingBox())!.x)).toBe(Math.round(floating.x));

  // dropped near its corner, it docks again
  const again = (await grip.boundingBox())!;
  await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2);
  await page.mouse.down();
  await page.mouse.move(again.x + again.width / 2 - 370, again.y + again.height / 2 + 250, { steps: 6 });
  await expect(page.locator("[data-call-slot]")).toHaveAttribute("data-active", "true");
  await page.mouse.up();
  await expect(controls).toHaveAttribute("data-call-docked", "true");
  expect(Math.round((await controls.boundingBox())!.y)).toBe(Math.round(docked.y));

  // the grip moves it from the keyboard: Escape puts it back, Home docks it
  await grip.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(controls).toHaveAttribute("data-call-docked", "false");
  expect(Math.round((await controls.boundingBox())!.x - docked.x)).toBe(40);
  await page.keyboard.press("Escape");
  await expect(controls).toHaveAttribute("data-call-docked", "true");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Home");
  await expect(controls).toHaveAttribute("data-call-docked", "true");
  // and a double-click on it docks a floating one
  await page.keyboard.press("ArrowUp");
  await grip.dblclick();
  await expect(controls).toHaveAttribute("data-call-docked", "true");

  // Escape mid-drag leaves it where it was
  const start = (await grip.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + 230, start.y - 200, { steps: 4 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(controls).toHaveAttribute("data-call-docked", "true");

  // locked, the grip goes and a drag does nothing; the title still opens the call
  await controls.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Call panel", exact: true }).hover();
  await page.getByRole("menuitem", { name: "Lock where it is", exact: true }).click();
  await expect(grip).toHaveCount(0);
  const locked = (await title.boundingBox())!;
  await page.mouse.move(locked.x + 30, locked.y + 8);
  await page.mouse.down();
  await page.mouse.move(locked.x + 230, locked.y - 200, { steps: 4 });
  await page.mouse.up();
  await expect(controls).toHaveAttribute("data-call-docked", "true");
  await title.click();
  expect(await page.evaluate(() => (window as any).modernVoiceTest.snapshot().actions)).toEqual([["open", 11]]);

  // the same place unlocks it, and the grip is back
  await controls.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Call panel", exact: true }).hover();
  await expect(page.getByRole("menuitem", { name: "Lock where it is", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Unlock", exact: true }).click();
  await expect(grip).toBeVisible();
});

test("the persistent call toolbar disappears during fullscreen and returns on browser exit", async ({ page }) => {
  await page.goto("/tests/regression/modern-voice.html");
  const controls = page.getByRole("region", { name: "Persistent call controls" });
  await expect(controls).toBeVisible();
  const microphone = controls.getByRole("button", { name: /^(Mute|Unmute) microphone$/ });
  const microphoneLabel = await microphone.getAttribute("aria-label");
  // Fullscreen the shell itself so the browser would otherwise include its toolbar.
  await page.evaluate(() => {
    const button = document.createElement("button");
    button.textContent = "Fullscreen fixture";
    button.style.cssText = "position:fixed;top:0;left:0;z-index:9999";
    button.onclick = () => {
      void document.querySelector("main")!.requestFullscreen();
    };
    document.body.append(button);
  });
  await page.getByRole("button", { name: "Fullscreen fixture", exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await expect(controls).toHaveCount(0);
  await page.evaluate(() => document.exitFullscreen());
  await expect(controls).toBeVisible();
  await expect(microphone).toHaveAttribute("aria-label", microphoneLabel!);
});
