import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { test as base, loginAs, waitForAuthenticatedApp } from "./helpers";

const apiUrl = "http://127.0.0.1:18778/api/v1";
const initialMessage = { statusMessage: "Working on status", statusEmoji: "🛠️" };
const test = base.extend<{ account: { headers: { Authorization: string } } }>({
  account: async ({ page, request }, use) => {
    // Each browser and test owns its user, so parallel sessions cannot change its status.
    const email = `status-${randomUUID()}@example.test`;
    const password = "e2e-status-password";
    const registration = await request.post(`${apiUrl}/auth/email/register`, { data: { email, password } });
    expect(registration.ok()).toBe(true);
    const { token } = await registration.json();
    const headers = { Authorization: `Bearer ${token}` };
    const seeded = await request.put(`${apiUrl}/user/status`, {
      headers,
      data: { activeStatus: "dnd", ...initialMessage },
    });
    expect(seeded.ok()).toBe(true);
    await loginAs(page, email, password);
    await use({ headers });
  },
});

async function openStatus(page: Page) {
  await page.getByRole("button", { name: "User profile", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Set status/ }).click();
}

async function closeStatus(page: Page) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

async function chooseStatus(page: Page, name: RegExp) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith("/api/v1/user/status") && response.request().method() === "PUT",
    ),
    page.getByRole("menuitemradio", { name }).click(),
  ]);
  expect(response.ok()).toBe(true);
  await closeStatus(page);
}

for (const [activeStatus, name] of [
  ["idle", /^Away/],
  ["busy", /^Busy/],
  ["dnd", /^Do not disturb/],
  ["offline", /^Invisible/],
  ["online", /^Online/],
] as const) {
  test(`${activeStatus} survives reload and preserves the status message`, async ({ page, request, account }) => {
    await openStatus(page);
    // The shared fixture starts in DND. Selecting the current choice is a
    // deliberate no-op, so exercise a real transition for this case as well.
    if (activeStatus === "dnd") {
      await chooseStatus(page, /^Away/);
      await openStatus(page);
    }
    await chooseStatus(page, name);
    await page.reload();
    await waitForAuthenticatedApp(page);
    await openStatus(page);
    await expect(page.getByRole("menuitemradio", { name })).toHaveAttribute("aria-checked", "true");
    const saved = await request.get(`${apiUrl}/user`, { headers: account.headers });
    expect((await saved.json()).user).toMatchObject({ activeStatus, ...initialMessage });
    await closeStatus(page);
  });
}

test("moving into the status submenu keeps the option available for selection", async ({ page, request, account }) => {
  await openStatus(page);
  const trigger = page.getByRole("menuitem", { name: /^Set status/ });
  const choice = page.getByRole("menuitemradio", { name: /^Busy/ });
  await expect(choice).toHaveAttribute("aria-checked", "false");
  await expect(page.locator('[data-slot="dropdown-menu-sub-content"]')).toHaveAttribute("data-side", "left");
  const bounds = (await trigger.boundingBox())!;
  await trigger.hover({ position: { x: bounds.width / 4, y: bounds.height / 2 } });
  await trigger.hover({ position: { x: (bounds.width * 3) / 4, y: bounds.height / 2 } });
  // Deliver leave separately from the next move, as Firefox can do under load.
  // The preceding rightward movement must not dismiss the submenu on the left.
  await choice.evaluate((item) => {
    const submenu = item.closest('[role="menu"]')!;
    const trigger = document.getElementById(submenu.getAttribute("aria-labelledby")!)!;
    const bounds = item.getBoundingClientRect();
    trigger.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        pointerType: "mouse",
        relatedTarget: item,
        clientX: bounds.x + bounds.width / 2,
        clientY: bounds.y + bounds.height / 2,
      }),
    );
  });
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await chooseStatus(page, /^Busy/);
  const saved = await request.get(`${apiUrl}/user`, { headers: account.headers });
  expect((await saved.json()).user).toMatchObject({ activeStatus: "busy", ...initialMessage });
});

test("clearing the status message persists without changing the presence choice", async ({
  page,
  request,
  account,
}) => {
  await openStatus(page);
  await page.getByRole("menuitem", { name: "Clear status message", exact: true }).click();
  await closeStatus(page);
  await expect
    .poll(async () => (await (await request.get(`${apiUrl}/user`, { headers: account.headers })).json()).user)
    .toMatchObject({ activeStatus: "dnd", statusMessage: null, statusEmoji: null });
  await page.reload();
  await waitForAuthenticatedApp(page);
  await openStatus(page);
  await expect(page.getByRole("menuitem", { name: "Clear status message", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitemradio", { name: /^Do not disturb/ })).toHaveAttribute("aria-checked", "true");
});

test("changing presence preserves a status message received from another session", async ({
  page,
  request,
  account,
}) => {
  await openStatus(page);
  await expect(page.getByRole("menuitemradio", { name: /^Do not disturb/ })).toHaveAttribute("aria-checked", "true");
  const newMessage = { statusMessage: "Updated from another session", statusEmoji: "🌴" };
  const changed = await request.put(`${apiUrl}/user/status`, {
    headers: account.headers,
    data: { activeStatus: "idle", ...newMessage },
  });
  expect(changed.ok()).toBe(true);
  await expect(page.getByRole("menuitemradio", { name: /^Away/ })).toHaveAttribute("aria-checked", "true");
  await chooseStatus(page, /^Online/);
  const saved = await request.get(`${apiUrl}/user`, { headers: account.headers });
  expect((await saved.json()).user).toMatchObject({ activeStatus: "online", ...newMessage });

  await openStatus(page);
  const cleared = await request.put(`${apiUrl}/user/status`, {
    headers: account.headers,
    data: { activeStatus: "idle", statusMessage: null, statusEmoji: null },
  });
  expect(cleared.ok()).toBe(true);
  await expect(page.getByRole("menuitemradio", { name: /^Away/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("menuitem", { name: "Clear status message", exact: true })).toHaveCount(0);

  const emojiOnly = await request.put(`${apiUrl}/user/status`, {
    headers: account.headers,
    data: { activeStatus: "dnd", statusEmoji: "🌴" },
  });
  expect(emojiOnly.ok()).toBe(true);
  await expect(page.getByRole("menuitemradio", { name: /^Do not disturb/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("menuitem", { name: "Clear status message", exact: true })).toBeVisible();
  await chooseStatus(page, /^Online/);
  const keptEmoji = await request.get(`${apiUrl}/user`, { headers: account.headers });
  expect((await keptEmoji.json()).user).toMatchObject({
    activeStatus: "online",
    statusMessage: null,
    statusEmoji: "🌴",
  });
});

test("a failed status save shows an error, keeps the saved choice, and can be retried", async ({ page, account }) => {
  void account;
  await openStatus(page);
  await expect(page.getByRole("menuitemradio", { name: /^Do not disturb/ })).toHaveAttribute("aria-checked", "true");
  await page.route("**/api/v1/user/status", (route) => route.abort("failed"));
  await page.getByRole("menuitemradio", { name: /^Invisible/ }).click();
  await expect(page.getByText("Couldn't change your status. Try again.", { exact: true })).toBeVisible();
  await closeStatus(page);
  await openStatus(page);
  await expect(page.getByRole("menuitemradio", { name: /^Do not disturb/ })).toHaveAttribute("aria-checked", "true");
  await page.unroute("**/api/v1/user/status");
  await chooseStatus(page, /^Invisible/);
  await openStatus(page);
  await expect(page.getByRole("menuitemradio", { name: /^Invisible/ })).toHaveAttribute("aria-checked", "true");
});
