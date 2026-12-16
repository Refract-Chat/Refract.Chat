import { expect, test, type Page } from "./test";

async function open(page: Page) {
  await page.goto("/tests/regression/shell.html?voice&review&calendarInvites");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  const inbox = page.getByRole("button", { name: "Inbox", exact: true });
  await expect(inbox.locator('[aria-label*="2 unread event invitations"]')).toBeVisible();
  await inbox.click();
  await expect(page.getByRole("article", { name: "Invitation to Raid planning", exact: true })).toBeVisible();
  return inbox;
}

test("Inbox shows personal invitations without consuming them and persists each RSVP choice", async ({ page }) => {
  const inbox = await open(page);
  const card = page.getByRole("article", { name: "Invitation to Raid planning", exact: true });
  expect(
    await page.evaluate(
      () =>
        (window as any).shellHarness.invitationCalls.filter(
          (call: any) => call.method === "read" || call.method === "readAll" || call.method === "respond",
        ).length,
    ),
  ).toBe(0);
  await card.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card.getByRole("button", { name: "Accept", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(inbox.locator('[aria-label*="1 unread event invitations"]')).toBeVisible();
  await card.getByRole("button", { name: "Tentative", exact: true }).click();
  await expect(card.getByRole("button", { name: "Tentative", exact: true })).toHaveAttribute("aria-pressed", "true");
  await card.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(card.getByRole("button", { name: "Decline", exact: true })).toHaveAttribute("aria-pressed", "true");
  const calls = await page.evaluate(() =>
    (window as any).shellHarness.invitationCalls
      .filter((call: any) => call.method === "respond")
      .map((call: any) => call.args),
  );
  expect(calls).toEqual([
    [801, "accepted"],
    [801, "tentative"],
    [801, "declined"],
  ]);
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("article", { name: "Invitation to Weekend games", exact: true })).toBeVisible();
});

test("opening one invitation marks only it read and shows attendee response labels in event details", async ({
  page,
}) => {
  const inbox = await open(page);
  await page
    .getByRole("article", { name: "Invitation to Raid planning", exact: true })
    .getByRole("button", { name: "Raid planning", exact: true })
    .click();
  await expect(page.getByRole("dialog", { name: "Raid planning", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog").getByLabel("Owner: Not responded", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).shellHarness.invitationCalls
        .filter((call: any) => call.method === "read")
        .map((call: any) => call.args),
    ),
  ).toEqual([[801]]);
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await expect(inbox.locator('[aria-label*="1 unread event invitations"]')).toBeVisible();
});

test("an invitation can be answered, and the answer changed, from the event's own details", async ({ page }) => {
  const inbox = await open(page);
  await page
    .getByRole("article", { name: "Invitation to Raid planning", exact: true })
    .getByRole("button", { name: "Raid planning", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Raid planning", exact: true });
  const answers = dialog.getByRole("group", { name: "Respond to Raid planning", exact: true });
  await expect(answers.getByRole("button", { pressed: true })).toHaveCount(0);
  await answers.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(answers.getByRole("button", { name: "Accept", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByLabel("Owner: Accepted", { exact: true })).toBeVisible();
  // changing their mind
  await answers.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(answers.getByRole("button", { name: "Decline", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(answers.getByRole("button", { name: "Accept", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(dialog.getByText("Your response: Not attending", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Owner: Not attending", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as any).shellHarness.invitationCalls
        .filter((call: any) => call.method === "respond")
        .map((call: any) => call.args),
    ),
  ).toEqual([
    [801, "accepted"],
    [801, "declined"],
  ]);
  // a refused answer says so and leaves the last one standing
  await page.evaluate(() => (window as any).shellHarness.failInvitationResponse(true));
  await answers.getByRole("button", { name: "Tentative", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Invitation response refused");
  await expect(answers.getByRole("button", { name: "Decline", exact: true })).toHaveAttribute("aria-pressed", "true");
  // an event the person was not invited to offers no answer
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(inbox.locator('[aria-label*="1 unread event invitations"]')).toBeVisible();
});

test("an unsuccessful RSVP leaves its unread invitation available for retry", async ({ page }) => {
  const inbox = await open(page);
  await page.evaluate(() => (window as any).shellHarness.failInvitationResponse(true));
  const card = page.getByRole("article", { name: "Invitation to Raid planning", exact: true });
  await card.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText("Invitation response refused");
  await expect(inbox.locator('[aria-label*="2 unread event invitations"]')).toBeVisible();
  await expect(card.getByRole("button", { name: "Accept", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.evaluate(() => (window as any).shellHarness.failInvitationResponse(false));
  await card.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(card.getByRole("button", { name: "Accept", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("alert")).toHaveCount(0);
});

test("mark all read includes invitations without answering them, and reconnect restores new invitations", async ({
  page,
}) => {
  const inbox = await open(page);
  await page.getByRole("button", { name: "Mark all inbox conversations as read", exact: true }).click();
  await expect(inbox.locator('[aria-label*="unread event invitations"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).shellHarness.invitations().map((item: any) => item.status))).toEqual(
    ["pending", "pending"],
  );
  await page.evaluate(() => {
    (window as any).shellHarness.invitationArrives(true);
    (window as any).shellHarness.emit("connect");
  });
  await expect(page.getByRole("article", { name: "Invitation to New live invitation", exact: true })).toBeVisible();
  await expect(inbox.locator('[aria-label*="1 unread event invitations"]')).toBeVisible();
});
