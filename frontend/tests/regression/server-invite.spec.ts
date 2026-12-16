import { expect, test, type Page } from "./test";

// a 1x1 picture, so the banner loads with the API cut off
const BANNER_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function open(page: Page, recipient = 1, inviteId: number | null = 701, bannerUrl: string | null = null) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  await page.evaluate(
    async ({ recipient, inviteId, bannerUrl }) => {
      const r = (window as any).regression;
      r.directedInvite(recipient, inviteId, bannerUrl);
      r.data.selectServer(null);
      await r.data.selectChannel(30);
    },
    { recipient, inviteId, bannerUrl },
  );
  const card = page.locator('[data-message-id="3901"]');
  await expect(card.getByText("Remote lounge", { exact: true })).toBeVisible();
  return card;
}

test("a directed remote invite remains actionable and refreshes the joined server without a socket echo", async ({
  page,
}) => {
  const card = await open(page);
  await card.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card.getByRole("button", { name: "Accept", exact: true })).toBeDisabled();
  await expect(card.getByRole("button", { name: "Decline", exact: true })).toBeDisabled();
  await page.evaluate(() => (window as any).regression.releaseDirectedInvite());
  await expect(card.getByText("Accepted", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Open server" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).regression.directedInviteAnswers)).toEqual(["accepted"]);
  expect(await page.evaluate(() => (window as any).regression.directedInviteRefreshes)).toBe(1);
});

test("a failed remote invite remains retryable and declining does not join or refresh servers", async ({ page }) => {
  const card = await open(page);
  await page.evaluate(() => {
    (window as any).regression.directedInviteFailure = true;
  });
  await card.getByRole("button", { name: "Accept", exact: true }).click();
  await page.evaluate(() => (window as any).regression.releaseDirectedInvite());
  await expect(page.getByText("Remote instance unavailable. Try again.", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Accept", exact: true })).toBeEnabled();
  await page.evaluate(() => {
    (window as any).regression.directedInviteFailure = false;
  });
  await card.getByRole("button", { name: "Decline", exact: true }).click();
  await page.evaluate(() => (window as any).regression.releaseDirectedInvite());
  await expect(card.getByText("Declined", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).regression.directedInviteRefreshes)).toBe(0);
});

test("a non-recipient and a pending invite without an answerable ID have no accept or decline actions", async ({
  page,
}) => {
  for (const [recipient, inviteId] of [
    [3, 701],
    [1, null],
  ] as const) {
    const card = await open(page, recipient, inviteId);
    await expect(card.getByRole("button", { name: "Accept", exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Decline", exact: true })).toHaveCount(0);
  }
});

test("an invite card shows its server's banner, and leaves out one that can't be loaded", async ({ page }) => {
  const card = await open(page, 1, 701, BANNER_URL);
  const banner = card.getByTestId("server-invite-banner");
  await expect(banner).toBeVisible();
  expect(await banner.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  // it spans the card, above what the card says
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));
  const layout = await banner.evaluate((image) => {
    const own = image.getBoundingClientRect();
    const card = image.parentElement!;
    const inner = card.clientWidth;
    const headline = card.querySelector("p")!.getBoundingClientRect();
    return { width: own.width, height: own.height, inner, bottom: own.bottom, headlineTop: headline.top };
  });
  expect(Math.abs(layout.width - layout.inner)).toBeLessThan(1);
  expect(layout.height).toBeGreaterThan(0);
  expect(layout.bottom).toBeLessThanOrEqual(layout.headlineTop);

  // the API is cut off here, so this one fails to load: no broken picture is shown
  const broken = await open(page, 1, 701, "/api/v1/media/server_banner/missing.png");
  await expect(broken.getByText("Remote lounge", { exact: true })).toBeVisible();
  await expect(broken.getByTestId("server-invite-banner")).toHaveCount(0);

  // nor is there a gap where a banner would be when the server has none
  const plain = await open(page);
  await expect(plain.getByTestId("server-invite-banner")).toHaveCount(0);
});

test("a refused invite's reason is shown in full without pushing the dialog's contents past its edge", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?review");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(async () => {
    const r = (window as any).regression;
    r.data.selectServer(1);
    await r.befriendInvited([{ id: 60, username: "a-friend-with-a-long-name@remote.instance.test" }]);
  });
  await page.getByRole("button", { name: "Review invite" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Invite", exact: true }).click();
  const reason = dialog.getByText(
    "You have already invited a-friend-with-a-long-name@remote.instance.test to Server 1.",
  );
  await expect(reason).toBeVisible();

  // the reason wraps rather than being cut short
  expect(await reason.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  // and nothing in the dialog reaches into its right padding, let alone past its edge
  const overhang = await dialog.evaluate((element) => {
    const style = getComputedStyle(element);
    const inner =
      element.getBoundingClientRect().right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
    // all but the close button, which sits in the padding
    const parts = [...element.querySelectorAll(":scope > :not(button), :scope > :not(button) *")];
    return Math.max(...parts.map((part) => part.getBoundingClientRect().right)) - inner;
  });
  expect(overhang).toBeLessThan(0.5);
});
