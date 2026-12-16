import { expect, test, type Page } from "./test";
import { clockTest } from "./clock";

async function openFixture(page: Page, query = "") {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/index.html?streamJoin&${query}`);
  await expect(page.getByTestId("ready")).toHaveText("true");
  await expect(page.getByTestId("messages")).toContainText("1000");
}

async function setStream(page: Page, channelId: number, streamType: "screen" | "webcam" | null = "screen") {
  await page.evaluate(
    ({ channelId, streamType }) => {
      (window as any).regression.userStream(channelId, streamType);
    },
    { channelId, streamType },
  );
  await expect
    .poll(() =>
      page.evaluate(
        ({ channelId }) => {
          return (window as any).regression.liveChannel(channelId)?.users[0]?.streams[0]?.streamType ?? null;
        },
        { channelId },
      ),
    )
    .toBe(streamType);
}

async function expectJoined(page: Page, channelId: number, serverId: string) {
  await expect(page.getByTestId("channel")).toHaveText(String(channelId));
  await expect(page.getByTestId("server")).toHaveText(serverId);
  await expect(page.getByTestId("route")).toHaveText("/");
  await expect
    .poll(() =>
      page.evaluate(() => ({
        joins: (window as any).regression.voiceJoins,
        streams: (window as any).regression.streamRequests,
      })),
    )
    .toEqual({ joins: [channelId], streams: [{ channelId, identity: "peer" }] });
  await expect(page.getByRole("button", { name: "Join stream", exact: true })).toHaveCount(0);
}

test("one click opens the mini profile without joining its stream", async ({ page }) => {
  await openFixture(page);
  await setStream(page, 22);
  await page.getByRole("button", { name: "Peer profile", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message @peer" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Join stream", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([]);
  await expect(page.getByTestId("channel")).toHaveText("10");
});

test("double clicking a streaming profile opens its server channel and joins once", async ({ page }) => {
  await openFixture(page);
  await setStream(page, 22);
  await page.evaluate(() => (window as any).regression.navigate("/invite/example"));
  await expect(page.getByTestId("route")).toHaveText("/invite/example");
  await page.getByRole("button", { name: "Peer profile", exact: true }).dblclick();
  await expectJoined(page, 22, "2");
  await expect(page.getByRole("textbox", { name: "Message @peer" })).toHaveCount(0);
});

test("the mini profile join button opens a stream in a direct chat", async ({ page }) => {
  await openFixture(page);
  await setStream(page, 30);
  await page.getByRole("button", { name: "Peer profile", exact: true }).click();
  await page.getByRole("button", { name: "Join stream", exact: true }).click();
  await expectJoined(page, 30, "home");
});

test("double clicking a user row without a profile popup still joins its stream", async ({ page }) => {
  await openFixture(page);
  await setStream(page, 22);
  await page.getByRole("button", { name: "Peer menu", exact: true }).dblclick();
  await expectJoined(page, 22, "2");
});

test("single clicking a streaming conversation row preserves its ordinary navigation", async ({ page }) => {
  await openFixture(page);
  await setStream(page, 22);
  await page.getByRole("button", { name: "Peer conversation", exact: true }).click();
  await expect(page.getByTestId("channel")).toHaveText("30");
  expect(await page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([]);
});

clockTest(
  "a streaming conversation navigates on its first click without waiting for a double click",
  async ({ page }) => {
    await openFixture(page);
    await setStream(page, 22);
    await page.getByRole("button", { name: "Peer conversation", exact: true }).click();
    await expect(page.getByTestId("channel")).toHaveText("30");
    expect(await page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([]);
  },
);

test("the mini profile join button switches to another server's stream", async ({ page }) => {
  await openFixture(page);
  await setStream(page, 22);
  await page.getByRole("button", { name: "Peer profile", exact: true }).click();
  await page.getByRole("button", { name: "Join stream", exact: true }).click();
  await expectJoined(page, 22, "2");
});

for (const streamType of [null, "webcam"] as const) {
  test(`${streamType ?? "non-streaming"} participants keep ordinary profile clicks and cannot join a stream`, async ({
    page,
  }) => {
    await openFixture(page);
    await setStream(page, 22, streamType);
    await page.getByRole("button", { name: "Peer profile", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Message @peer" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Join stream", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Peer profile", exact: true }).dblclick();
    await expect(page.getByTestId("channel")).toHaveText("10");
    expect(
      await page.evaluate(() => ({
        joins: (window as any).regression.voiceJoins,
        streams: (window as any).regression.streamRequests,
      })),
    ).toEqual({ joins: [], streams: [] });
  });
}

test("stopping a stream removes its join button from an already open profile", async ({ page }) => {
  await openFixture(page);
  await setStream(page, 22);
  await page.getByRole("button", { name: "Peer profile", exact: true }).click();
  await expect(page.getByRole("button", { name: "Join stream", exact: true })).toBeVisible();
  await setStream(page, 22, null);
  await expect(page.getByRole("button", { name: "Join stream", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Peer profile", exact: true }).dblclick();
  expect(await page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([]);
});

test("double clicks while joining request the stream only once", async ({ page }) => {
  await openFixture(page, "delayStreamJoin");
  await setStream(page, 22);
  const profile = page.getByRole("button", { name: "Peer profile", exact: true });
  await profile.dblclick();
  await expect.poll(() => page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([22]);
  await profile.dblclick();
  expect(await page.evaluate(() => (window as any).regression.voiceJoins)).toEqual([22]);
  await page.evaluate(() => (window as any).regression.finishVoiceJoin());
  await expectJoined(page, 22, "2");
});
