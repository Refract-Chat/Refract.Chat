import { expect, test, type Page } from "./test";

function sound(serverId: number, name: string) {
  return {
    id: 81,
    guid: `sound:remote.example:11111111-1111-4111-8111-11111111111${serverId}`,
    serverId,
    name,
    emoji: null,
    volume: 80,
    durationMs: 1000,
    url: `https://remote.example/${serverId}.wav`,
    createdBy: null,
    createdAt: null,
  };
}

async function openChoices(page: Page, serverId: number) {
  await page
    .locator(".shell-server-entry")
    .filter({ hasText: `Server ${serverId}` })
    .click({ button: "right" });
  await expect(page.getByRole("menu").getByText("Hosted on remote.example", { exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Entrance sound", exact: true }).hover();
  await expect(page.getByRole("menuitemradio", { name: "None", exact: true })).toBeVisible();
}

async function start(page: Page) {
  await page.goto("/tests/regression/index.html?server&serverInstance=remote.example");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
}

test("external members choose independent entrances from each destination server's soundboard", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/soundboard/server/*", (route) => {
    const serverId = Number(route.request().url().split("/").pop());
    return route.fulfill({ json: { success: true, sounds: [sound(serverId, serverId === 1 ? "Chime" : "Fanfare")] } });
  });
  await start(page);

  await openChoices(page, 1);
  await expect(page.getByRole("menuitemradio", { name: "Fanfare", exact: true })).toHaveCount(0);
  await page.getByRole("menuitemradio", { name: "Chime", exact: true }).click();
  await openChoices(page, 2);
  await expect(page.getByRole("menuitemradio", { name: "None", exact: true })).toBeChecked();
  await expect(page.getByRole("menuitemradio", { name: "Chime", exact: true })).toHaveCount(0);
  await page.getByRole("menuitemradio", { name: "Fanfare", exact: true }).click();

  await openChoices(page, 1);
  await expect(page.getByRole("menuitemradio", { name: "Chime", exact: true })).toBeChecked();
  await page.getByRole("menuitemradio", { name: "None", exact: true }).click();
  await openChoices(page, 2);
  await expect(page.getByRole("menuitemradio", { name: "Fanfare", exact: true })).toBeChecked();
});

test("a temporarily unavailable remote soundboard can be retried in the entrance menu", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/soundboard/server/1", (route) => {
    attempts++;
    return attempts === 1
      ? route.fulfill({ status: 502, json: { success: false, error: { message: "Remote server is unavailable." } } })
      : route.fulfill({ json: { success: true, sounds: [sound(1, "Chime")] } });
  });
  await start(page);
  await openChoices(page, 1);
  await page.getByRole("menuitem", { name: "Retry loading sounds", exact: true }).click();
  await expect(page.getByRole("menuitemradio", { name: "Chime", exact: true })).toBeVisible();
  expect(attempts).toBe(2);
  await page.getByRole("menuitemradio", { name: "Chime", exact: true }).click();
  await openChoices(page, 1);
  await expect(page.getByRole("menuitemradio", { name: "Chime", exact: true })).toBeChecked();
});

test("removing a remote entrance sound clears the displayed selection", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/api/v1/soundboard/server/1", (route) =>
    route.fulfill({ json: { success: true, sounds: [sound(1, "Chime")] } }),
  );
  await start(page);
  await openChoices(page, 1);
  await page.getByRole("menuitemradio", { name: "Chime", exact: true }).click();
  await openChoices(page, 1);
  await expect(page.getByRole("menuitemradio", { name: "Chime", exact: true })).toBeChecked();
  await page.evaluate(() =>
    (window as any).regression.deliver("server:soundboard:updated", { serverId: 1, sounds: [] }),
  );
  await expect(page.getByRole("menuitemradio", { name: "Chime", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitemradio", { name: "None", exact: true })).toBeChecked();
  await expect(page.getByText("This server has no sounds yet.", { exact: true })).toBeVisible();
});
