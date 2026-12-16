import { expect, test, type Page } from "./test";

const activity = {
  id: 1,
  name: "Refract Tac Toe",
  url: "https://celzor.github.io/refract-tack-toe/",
  description: "Play together",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};

async function fillActivity(page: Page) {
  await page.getByRole("textbox", { name: "Activity name", exact: true }).fill(activity.name);
  await page.getByRole("textbox", { name: "Activity address" }).fill(activity.url);
  await page.getByRole("textbox", { name: "Activity description" }).fill(activity.description);
}

test("a browser-blocked catalog request explains connection checks and retry keeps the draft", async ({ page }) => {
  let blocked = true;
  await page.route("**/api/v1/activity", async (route) => {
    if (blocked) await route.abort("blockedbyclient");
    else await route.fulfill({ json: { success: true, activities: [] } });
  });
  await page.goto("/tests/regression/activity-manager.html");
  await expect(page.getByRole("alert")).toContainText("Couldn't reach the activities service.");
  await expect(page.getByRole("alert")).toContainText("browser extension or DevTools");
  await fillActivity(page);
  blocked = false;
  await page.getByRole("button", { name: "Retry loading activities" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("No activities yet.", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Activity address" })).toHaveValue(activity.url);
});

test("a browser-blocked save retains the draft and can be resubmitted after unblocking", async ({ page }) => {
  let blocked = true;
  let writes = 0;
  await page.route("**/api/v1/activity", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { success: true, activities: [] } });
    } else {
      writes++;
      if (blocked) await route.abort("blockedbyclient");
      else await route.fulfill({ status: 201, json: { success: true, activity } });
    }
  });
  await page.goto("/tests/regression/activity-manager.html");
  await expect(page.getByText("No activities yet.", { exact: true })).toBeVisible();
  await fillActivity(page);
  await page.getByRole("button", { name: "Add activity", exact: true }).click();
  await expect(page.getByText(/Couldn't reach the activities service/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Activity name", exact: true })).toHaveValue(activity.name);
  await expect(page.getByRole("textbox", { name: "Activity address" })).toHaveValue(activity.url);
  expect(writes).toBe(1);
  blocked = false;
  await page.getByRole("button", { name: "Add activity", exact: true }).click();
  await expect(page.getByRole("list", { name: "Activities" })).toContainText(activity.name);
  await expect(page.getByRole("textbox", { name: "Activity name", exact: true })).toHaveValue("");
  expect(writes).toBe(2);
});

test("a missing activities endpoint explains the instance error and retry preserves the draft", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/v1/activity", async (route) => {
    expect(route.request().method()).toBe("GET");
    if (++requests === 1) {
      await route.fulfill({ status: 404, json: { success: false, error: { code: "not_found" } } });
    } else {
      await route.fulfill({ json: { success: true, activities: [] } });
    }
  });
  await page.goto("/tests/regression/activity-manager.html");
  await expect(page.getByRole("alert")).toContainText("The instance's activities service is unavailable.");
  await expect(page.getByRole("alert")).not.toContainText("That item no longer exists");
  await fillActivity(page);
  await page.getByRole("button", { name: "Retry loading activities" }).click();
  await expect(page.getByText("No activities yet.", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Activity address" })).toHaveValue(activity.url);
  expect(requests).toBe(2);
});

test("saving a GitHub Pages activity recovers a failed catalog read and shows all saved entries", async ({ page }) => {
  let reads = 0;
  const created: unknown[] = [];
  await page.route("**/api/v1/activity", async (route) => {
    if (route.request().method() === "POST") {
      created.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, json: { success: true, activity } });
    } else if (++reads === 1) {
      await route.fulfill({ status: 503, json: { success: false, error: { code: "internal_server_error" } } });
    } else {
      await route.fulfill({
        json: { success: true, activities: [activity, { ...activity, id: 2, name: "Existing board" }] },
      });
    }
  });
  await page.goto("/tests/regression/activity-manager.html");
  await expect(page.getByRole("alert")).toBeVisible();
  await fillActivity(page);
  await page.getByRole("button", { name: "Add activity", exact: true }).click();
  await expect(page.getByRole("list", { name: "Activities" })).toContainText(activity.name);
  await expect(page.getByRole("list", { name: "Activities" })).toContainText("Existing board");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Activity name", exact: true })).toHaveValue("");
  expect(created).toEqual([{ name: activity.name, url: activity.url, description: activity.description }]);
  expect(reads).toBe(2);
});

test("an admin refreshes an activity after its page changed", async ({ page }) => {
  const refreshes: string[] = [];
  await page.route("**/api/v1/activity", (route) => route.fulfill({ json: { success: true, activities: [activity] } }));
  await page.route("**/api/v1/activity/1/refresh", async (route) => {
    refreshes.push(route.request().method());
    await route.fulfill({ json: { success: true, activity: { ...activity, revision: refreshes.length } } });
  });
  await page.goto("/tests/regression/activity-manager.html");
  const row = page.getByRole("list", { name: "Activities" }).getByRole("listitem");
  await expect(row.getByRole("button", { name: `Refresh ${activity.name}` })).toBeVisible();
  await row.getByRole("button", { name: `Refresh ${activity.name}` }).click();
  await expect(page.getByText(`Refreshed ${activity.name}`)).toBeVisible();
  await expect(page.getByText("Calls with it open load it again, and everyone gets its latest files.")).toBeVisible();
  expect(refreshes).toEqual(["POST"]);
});
