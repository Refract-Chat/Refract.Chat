import { expect, test } from "./test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html");
  await expect(page.getByTestId("messages")).toContainText("1000");
});

test("mention picker inserts stable user and role tokens with readable labels", async ({ page }) => {
  const input = page.locator('[contenteditable="true"]');
  await input.fill("@pe");
  await expect(page.getByRole("option", { name: "@peer user" })).toBeVisible();
  await input.press("Enter");
  await expect(page.getByTestId("draft")).toHaveText("<@user:2>");
  await expect(input).toContainText("@peer");
  await input.pressSequentially("@Mod");
  await input.press("Tab");
  await expect(page.getByTestId("draft")).toContainText("<@role:5>");
  await expect(page.getByTestId("rendered-message")).toContainText("@Moderators");
});

test("mention picker includes only people with access to the current channel", async ({ page }) => {
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(10, [1, 2]);
    control.deliver("server:user:permissions:changed", { serverId: 1 });
  });
  const input = page.locator('[contenteditable="true"]');
  await input.fill("@pe");
  await expect(page.getByRole("option", { name: "@peer user" })).toBeVisible();
  await input.fill("@other");
  await expect(page.getByRole("option", { name: "@other user" })).toHaveCount(0);
});

test("everyone and channel are available and code mentions stay literal", async ({ page }) => {
  const input = page.locator('[contenteditable="true"]');
  await input.fill("@");
  await expect(page.getByRole("option", { name: "@Everyone everyone" })).toBeVisible();
  await expect(page.getByRole("option", { name: "@channel channel" })).toBeVisible();
  await page.getByRole("option", { name: "@Everyone everyone" }).click();
  await expect(page.getByTestId("draft")).toHaveText("@everyone");
  await input.fill("`@everyone` \\@channel");
  await expect(page.getByTestId("rendered-message").locator("[data-mention-type]")).toHaveCount(0);
});

test("only the mention audience gets an @ badge and popup for another channel; mute still wins", async ({ page }) => {
  // Open conversations suppress toasts even while unfocused; test delivery from another channel.
  await page.evaluate(() => (window as any).regression.data.selectChannel(30));
  await expect(page.getByTestId("channel")).toHaveText("30");
  const badge = page.getByTestId("activity-badge");
  await page.evaluate(() => (window as any).regression.emit(1002, 10, 2, [3]));
  await expect(badge).toHaveText("");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  await page.evaluate(() => (window as any).regression.emit(1003, 10, 2, [1]));
  await expect(badge.locator('[aria-label="1 mention"]')).toHaveText("@");
  await expect(badge.locator('[aria-label="1 unread"]')).toHaveText("1");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
  await page.evaluate(async () => {
    const r = (window as any).regression;
    await r.data.setPeerMuted(2, true);
    r.emit(1004, 10, 2, [1]);
  });
  await expect(badge).toHaveText("");
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
});

test("ordinary messages raise a count without an @, and both show together", async ({ page }) => {
  const badge = page.getByTestId("activity-badge");
  await page.evaluate(() => (window as any).regression.emit(1002, 10));
  await expect(badge.locator('[aria-label="1 unread"]')).toHaveText("1");
  await expect(badge.locator('[aria-label$="mention"], [aria-label$="mentions"]')).toHaveCount(0);
  await page.evaluate(() => (window as any).regression.emit(1003, 10, 2, [1]));
  await expect(badge.locator('[aria-label="2 unread"]')).toHaveText("2");
  await expect(badge.locator('[aria-label="1 mention"]')).toHaveText("@");
});

test("volume is an inline slider and closing the menu saves the final value", async ({ page }) => {
  await page.getByRole("button", { name: "Peer menu" }).click({ button: "right" });
  const slider = page.getByRole("slider", { name: "User volume" });
  await expect(slider).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await slider.focus();
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("105");
  await slider.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).regression.data.getPeerVolume(2))).toBe(105);
  await page.getByRole("button", { name: "Peer menu" }).click({ button: "right" });
  await expect(slider).toHaveValue("105");
  await expect(slider).toHaveAttribute("max", "400");
  await slider.focus();
  await slider.press("End");
  await expect(slider).toHaveValue("400");
  await slider.press("Escape");
  await expect.poll(() => page.evaluate(() => (window as any).regression.data.getPeerVolume(2))).toBe(400);
  await page.getByRole("button", { name: "Peer menu" }).click({ button: "right" });
  await expect(slider).toHaveValue("400");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(slider).toHaveValue("100");
  await expect(slider).toHaveAttribute("max", "400");
  await expect(page.getByRole("menu")).toBeVisible();
});
