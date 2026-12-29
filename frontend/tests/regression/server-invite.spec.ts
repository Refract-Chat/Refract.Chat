import { expect, test, type Page } from "./test";

const code = "Ab3dE5gH7j";

/** the row of a message saying `content`, where OWN stands for this instance's address */
async function say(page: Page, content: string) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  await page.evaluate(async (content) => {
    const r = (window as any).regression;
    r.emit(3901, 30, 2, undefined, { content: content.replaceAll("OWN", location.origin) });
    r.data.selectServer(null);
    await r.data.selectChannel(30);
  }, content);
  const row = page.locator('[data-message-id="3901"]');
  await expect(row).toBeVisible();
  return row;
}
const previews = (page: Page) => page.evaluate(() => (window as any).regression.invitePreviews);

test("an invite link in a message is drawn as its server, and joins it", async ({ page }) => {
  const row = await say(page, `join us OWN/invite/${code}`);
  const card = row.getByTestId("invite-link-card");
  await expect(card.getByRole("heading", { name: "Server 2" })).toBeVisible();
  await expect(card.getByText("peer invited you to join")).toBeVisible();
  await expect(row.getByText("join us")).toBeVisible();
  await expect(row.getByRole("link")).toHaveCount(0);
  await card.getByRole("button", { name: "Join server" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).regression.data.selectedServerId)).toBe(2);
  expect(await previews(page)).toEqual([[code, null]]);
});

test("an invite to an unfamiliar instance is looked up only when asked", async ({ page }) => {
  const row = await say(page, `https://unknown.example/invite/${code}`);
  await expect(row.getByRole("link")).toHaveAttribute("href", `https://unknown.example/invite/${code}`);
  expect(await previews(page)).toEqual([]);
  await row.getByRole("button", { name: "Show invite" }).click();
  await expect(row.getByRole("button", { name: "Join server" })).toBeVisible();
  expect(await previews(page)).toEqual([[code, "unknown.example"]]);
});

test("invite links in code, spoilers and other addresses are left as they are", async ({ page }) => {
  const row = await say(page, `\`OWN/invite/${code}\` ||OWN/invite/${code}|| OWN/invite/${code}/more`);
  await expect(row.getByText("/more")).toBeVisible();
  await expect(row.getByTestId("invite-link-card")).toHaveCount(0);
  expect(await previews(page)).toEqual([]);
  await row.getByTitle("click to reveal").click();
  await expect(row.getByTestId("invite-link-card")).toHaveCount(1);
});

test("a refused invite's reason is shown in full, and the invite can be sent again", async ({ page }) => {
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
  const reason = dialog.getByText("a-friend-with-a-long-name@remote.instance.test takes no messages from you.");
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

  await dialog.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(dialog.getByText("Invited", { exact: true })).toBeVisible();
  await expect(reason).toHaveCount(0);
  const origin = new URL(page.url()).origin;
  expect(await page.evaluate(() => (window as any).regression.invites.map((invite: unknown[]) => invite[2]))).toEqual([
    origin,
    origin,
  ]);
});
