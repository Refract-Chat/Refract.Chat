import { test, expect } from "./test";

const openVoiceHarness = async (page: any, extra = "") => {
  await page.route("**/api/**", (route: any) => route.abort());
  await page.goto(`/tests/regression/index.html?voice${extra}`);
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(async () => {
    const c = (window as any).regression;
    await c.data.selectServer(1);
    c.selfInCall();
  });
};

test("after being moved, you are listed only in the call you are in, not the channel still selected", async ({
  page,
}) => {
  await openVoiceHarness(page);
  // connected to 11 while 12 - the channel a move took them from - stays selected
  await page.evaluate(() => (window as any).regression.data.selectChannel(12));
  await expect(page.locator('[data-voice-user-id="2"]')).toBeVisible();
  await expect(page.getByText("owner", { exact: true })).toHaveCount(1);
  await expect(page.locator('[data-voice-user-id="1"]')).toHaveCount(1);
});

test("someone in the call from the mobile app shows a phone, and their volume there is their own", async ({ page }) => {
  await openVoiceHarness(page);
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.data.selectChannel(11);
    // turned right up for their desktop
    void r.data.setPeerVolume(2, 300);
    r.deliver("channel:participant:joined", {
      channelId: 11,
      channelLive: {
        users: [
          { id: 1, guid: "self-guid", username: "owner", streams: [] },
          { id: 2, guid: "peer", username: "peer", streams: [], client: "mobile" },
        ],
      },
    });
  });
  const peer = page.locator('[data-voice-user-id="2"]');
  await expect(peer.locator('[data-voice-status="mobile"]')).toHaveCount(1);
  await expect(page.locator('[data-voice-user-id="1"] [data-voice-status="mobile"]')).toHaveCount(0);

  await peer.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("button", { name: /^Mobile/ })).toHaveAttribute("aria-pressed", "true");
  const slider = menu.getByRole("slider", { name: "User volume" });
  // the desktop boost is not their phone's
  await expect(slider).toHaveValue("100");
  await slider.focus();
  await slider.press("ArrowLeft");
  await expect(slider).toHaveValue("95");
  // and the desktop one is still there to change
  await menu.getByRole("button", { name: "Desktop", exact: true }).click();
  await expect(slider).toHaveValue("300");
  await slider.press("Escape");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const data = (window as any).regression.data;
        return [data.getPeerVolume(2), data.getPeerVolume(2, "mobile")];
      }),
    )
    .toEqual([300, 95]);
});

test("right-clicking yourself in the call offers devices, your profile and disconnecting", async ({ page }) => {
  await openVoiceHarness(page);
  await page.evaluate(() => (window as any).regression.data.selectChannel(11));
  await page.locator('[data-voice-user-id="1"]').click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByText("Input device")).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "View Profile" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Change nickname" })).toBeVisible();
  // none of the things you would do to someone else
  await expect(menu.getByText("Add friend")).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: /mute soundboard/i })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.voiceLeaves.length)).toBe(1);
});

test("a voice user's right-click menu saves soundboard mute independently and retains socket updates", async ({
  page,
}) => {
  await openVoiceHarness(page);
  await page.evaluate(() => (window as any).regression.data.selectChannel(11));
  const peer = page.locator('[data-voice-user-id="2"]');
  await peer.click({ button: "right" });
  const mute = page.getByRole("menuitem", { name: "Mute soundboard", exact: true });
  await expect(mute).toBeVisible();
  await expect(mute).toHaveAttribute("title", "Entrance sounds will still play.");
  await mute.click();
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.data.peerSettings[2]?.soundboardMuted))
    .toBe(true);
  expect(await page.evaluate(() => (window as any).regression.peerWrites)).toEqual([
    { peerId: 2, changes: { soundboardMuted: true } },
  ]);
  await page.evaluate(() =>
    (window as any).regression.deliver("user:peer:setting:updated", {
      peerSetting: {
        peerId: 2,
        maskedStatus: null,
        isMuted: false,
        soundboardMuted: true,
        volumePercent: null,
        mobileVolumePercent: null,
        note: null,
        tags: [],
      },
    }),
  );
  await peer.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Unmute soundboard", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).regression.data.isPeerMuted(2))).toBe(false);
  await page.getByRole("menuitem", { name: "Unmute soundboard", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => !!(window as any).regression.data.peerSettings[2]?.soundboardMuted))
    .toBe(false);
  expect(await page.evaluate(() => (window as any).regression.peerWrites)).toEqual([
    { peerId: 2, changes: { soundboardMuted: true } },
    { peerId: 2, changes: { soundboardMuted: false } },
  ]);
});

test("a failed soundboard mute rolls back and the voice menu can retry", async ({ page }) => {
  await openVoiceHarness(page);
  await page.evaluate(() => {
    const r = (window as any).regression;
    r.data.selectChannel(11);
    r.failNextPeerWrite();
  });
  const peer = page.locator('[data-voice-user-id="2"]');
  await peer.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mute soundboard", exact: true }).click();
  await expect(page.locator("[data-sonner-toast]")).toContainText("Could not change soundboard mute. Try again.");
  expect(await page.evaluate(() => !!(window as any).regression.data.peerSettings[2]?.soundboardMuted)).toBe(false);
  await peer.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mute soundboard", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.data.peerSettings[2]?.soundboardMuted))
    .toBe(true);
});

for (const fail of [false, true]) {
  for (const muted of [true, false]) {
    test(`a delayed volume ${fail ? "failure" : "response"} retains a newer soundboard ${muted ? "mute" : "unmute"}`, async ({
      page,
    }) => {
      await openVoiceHarness(page);
      await page.evaluate(
        async ({ fail, muted }) => {
          const r = (window as any).regression;
          r.data.selectChannel(11);
          if (!muted) await r.data.setPeerSoundboardMuted(2, true);
          r.delayNextPeerWrite(fail);
          void r.data.setPeerVolume(2, 50).then(() => (r.volumeWriteFinished = true));
        },
        { fail, muted },
      );
      const peer = page.locator('[data-voice-user-id="2"]');
      await peer.click({ button: "right" });
      await page.getByRole("menuitem", { name: muted ? "Mute soundboard" : "Unmute soundboard", exact: true }).click();
      await expect
        .poll(() => page.evaluate(() => !!(window as any).regression.data.peerSettings[2]?.soundboardMuted))
        .toBe(muted);
      await page.evaluate(() => (window as any).regression.finishPeerWrite());
      await expect.poll(() => page.evaluate(() => (window as any).regression.volumeWriteFinished)).toBe(true);
      expect(await page.evaluate(() => !!(window as any).regression.data.peerSettings[2]?.soundboardMuted)).toBe(muted);
      await peer.click({ button: "right" });
      await expect(
        page.getByRole("menuitem", { name: muted ? "Unmute soundboard" : "Mute soundboard", exact: true }),
      ).toBeVisible();
    });
  }
}

test("left-clicking yourself in the channel opens your mini profile without disconnecting", async ({ page }) => {
  await openVoiceHarness(page);
  await page.locator('[data-voice-user-id="1"]').click();
  const card = page.getByRole("dialog", { name: "Your profile", exact: true });
  await expect(card).toBeVisible();
  await expect(card.locator('.profile[data-surface="card"][data-self]')).toBeVisible();
  await expect(card.getByRole("button", { name: "View full profile" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).regression.voiceLeaves)).toEqual([]);
});

test("call tiles share user actions and Hide Webcam stays in sync with the channel menu", async ({ page }) => {
  await openVoiceHarness(page, "&tiles&profile=call");
  const tile = page.locator('[data-call-user-id="2"]');
  await expect(tile.locator("video")).toHaveCount(1);
  await tile.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Message", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "View Profile", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Add friend", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Disconnect", exact: true })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Hide Webcam", exact: true }).click();
  await expect(tile.locator("video")).toHaveCount(0);
  await expect(tile.locator('.profile[data-surface="call"]')).toBeVisible();
  await page.locator('[data-voice-user-id="2"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Show Webcam", exact: true }).click();
  await expect(tile.locator("video")).toHaveCount(1);
});

test("your own menu in the call sets input sensitivity, and leaves noise suppression to the settings screen", async ({
  page,
}) => {
  await openVoiceHarness(page);
  await page.evaluate(() => (window as any).regression.data.selectChannel(11));
  await page.locator('[data-voice-user-id="1"]').click({ button: "right" });
  const menu = page.getByRole("menu").first();

  // devices, then volumes, then the sensitivity, with the settings screen last
  await expect(menu.getByRole("menuitem", { name: "Input device" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Volume controls" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Noise suppression" })).toHaveCount(0);
  // choosing how the microphone is sent is the call panel's microphone's own
  await expect(menu.getByRole("menuitemradio", { name: /^Push to talk/ })).toHaveCount(0);

  await menu.getByRole("menuitem", { name: "Input sensitivity" }).hover();
  await page.getByRole("menuitemradio", { name: /^Manual/ }).click();

  await expect
    .poll(() => page.evaluate(() => (window as any).regression.audioSettingsUpdates))
    .toEqual([{ autoSensitivity: false }]);
  await expect(page.getByRole("menu").first().getByRole("menuitem", { name: "Voice settings" })).toBeVisible();
});

test("right-clicking someone else in the call offers friendship and the moderation your roles allow", async ({
  page,
}) => {
  await openVoiceHarness(page);
  await page.evaluate(() => (window as any).regression.data.selectChannel(11));
  await page.locator('[data-voice-user-id="2"]').click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Add friend" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Disconnect" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Ban" })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Timeout" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Time out peer");
  await dialog.getByRole("radio", { name: "1 hour" }).click();
  await dialog.getByRole("checkbox").click();
  // an empty message cannot be sent once you have said you will send one
  await expect(dialog.getByRole("button", { name: "Time out" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Message to send them" }).fill("cool it");
  await dialog.getByRole("button", { name: "Time out" }).click();

  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.moderationCalls))
    .toEqual([["timeout", 1, 2, 3600, "cool it"]]);
});

test("a message a moderator sent while you were away waits until you mark it read", async ({ page }) => {
  await openVoiceHarness(page, "&notice");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("You were banned from Old haunt");
  await expect(dialog).toContainText("spamming invites");
  // it cannot be waved away
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "Mark as read" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.acknowledgedNotices)).toEqual([7]);
});

test("a ban takes the server out of your list and out of view straight away", async ({ page }) => {
  await openVoiceHarness(page);
  await page.evaluate(() => (window as any).regression.deliver("server:member:left", { serverId: 1, userId: 1 }));
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.data.servers.map((server: any) => server.id)))
    .toEqual([2]);
  expect(await page.evaluate(() => (window as any).regression.data.selectedServerId)).toBeNull();
});
