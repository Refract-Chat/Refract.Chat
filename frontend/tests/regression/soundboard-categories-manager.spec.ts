import { expect, test, type Page } from "./test";

async function openManager(page: Page) {
  let categories = [
    { id: 7, guid: "soundcategory:local.example:11111111-1111-4111-8111-111111111111", serverId: 1, name: "Reactions" },
  ];
  let sounds = [
    { id: 1, name: "Airhorn", categoryId: 7 as number | null },
    { id: 2, name: "Applause", categoryId: null as number | null },
  ].map((sound) => ({
    ...sound,
    guid: `sound:local.example:11111111-1111-4111-8111-11111111111${sound.id}`,
    serverId: 1,
    emoji: null,
    volume: 80,
    durationMs: 1000,
    url: `/sound-${sound.id}.wav`,
    createdBy: null,
    createdAt: null,
  }));
  let uncategorizedPosition: number | undefined;
  const writes: { method: string; path: string; body: any }[] = [];
  await page.route("**/api/**", (route) => route.abort());
  await page.route(/\/api\/v1\/soundboard\/server\/1(?:\/.*)?$/, async (route) => {
    const method = route.request().method();
    const path = new URL(route.request().url()).pathname;
    if (method === "GET") return route.fulfill({ json: { success: true, sounds, categories, uncategorizedPosition } });
    const body = route.request().postData() ? route.request().postDataJSON() : null;
    writes.push({ method, path, body });
    if (path.endsWith("/categories/order")) {
      categories = body.order.flatMap((id: number | null) => categories.filter((category) => category.id === id));
      uncategorizedPosition = body.order.indexOf(null);
      return route.fulfill({ json: { success: true } });
    }
    if (path.includes("/categories")) {
      if (body?.name === "Duplicate") {
        return route.fulfill({
          status: 400,
          json: {
            success: false,
            error: { code: "invalid_parameters", message: "There is already a category called Duplicate here." },
          },
        });
      }
      const id = method === "POST" ? 8 : Number(path.split("/").pop());
      if (method === "DELETE") {
        categories = categories.filter((category) => category.id !== id);
        sounds = sounds.map((sound) => (sound.categoryId === id ? { ...sound, categoryId: null } : sound));
        return route.fulfill({ json: { success: true } });
      }
      const category = {
        id,
        guid: `soundcategory:local.example:11111111-1111-4111-8111-11111111111${id}`,
        serverId: 1,
        name: body.name,
      };
      categories = [...categories.filter((entry) => entry.id !== id), category];
      return route.fulfill({ json: { success: true, category } });
    }
    const id = Number(path.split("/").pop());
    sounds = sounds.map((sound) => (sound.id === id ? { ...sound, ...body } : sound));
    return route.fulfill({ json: { success: true, sound: sounds.find((sound) => sound.id === id) } });
  });
  await page.goto("/tests/regression/index.html?server");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await page.evaluate(() => (window as any).regression.data.selectServer(1));
  await page.getByRole("button", { name: "Manage channels", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Server Settings", exact: true });
  await settings.getByRole("button", { name: "Soundboard", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Edit Airhorn", exact: true })).toBeVisible();
  return { settings, writes };
}

test("server managers create and rename categories, assign sounds, and remove categories without deleting sounds", async ({
  page,
}) => {
  const { settings, writes } = await openManager(page);
  await settings.getByRole("button", { name: "Add category", exact: true }).click();
  const create = settings.getByRole("form", { name: "Add sound category" });
  await expect(create.getByLabel("Category name", { exact: true })).toBeFocused();
  await create.getByLabel("Category name", { exact: true }).fill("Celebrations");
  await create.getByLabel("Category name", { exact: true }).press("Enter");
  const celebrations = settings.getByRole("region", { name: "Celebrations category", exact: true });
  await expect(celebrations).toContainText("No sounds here.");

  await settings.getByRole("button", { name: "Edit Applause", exact: true }).click();
  await settings.getByRole("combobox", { name: "Category", exact: true }).click();
  await page.getByRole("option", { name: "Celebrations", exact: true }).click();
  await settings.getByRole("button", { name: "Save sound", exact: true }).click();
  await expect(celebrations.getByRole("button", { name: "Edit Applause", exact: true })).toBeVisible();
  expect(writes.find((write) => write.path.endsWith("/1/2"))?.body.categoryId).toBe(8);

  await settings.getByRole("button", { name: "Rename Celebrations category", exact: true }).click();
  const rename = settings.getByRole("form", { name: "Rename sound category" });
  await rename.getByLabel("Category name", { exact: true }).fill("Cheers");
  await rename.getByRole("button", { name: "Save category", exact: true }).click();
  const cheers = settings.getByRole("region", { name: "Cheers category", exact: true });
  await expect(cheers.getByRole("button", { name: "Edit Applause", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Remove Cheers category", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Remove Cheers category?", exact: true });
  await expect(confirm).toContainText("Its sounds will move to Uncategorized");
  await confirm.getByRole("button", { name: "Remove category", exact: true }).click();
  await expect(cheers).toHaveCount(0);
  await expect(
    settings
      .getByRole("region", { name: "Uncategorized category", exact: true })
      .getByRole("button", { name: "Edit Applause", exact: true }),
  ).toBeVisible();
  expect(writes.filter((write) => write.method === "DELETE").map((write) => write.path)).toEqual([
    "/api/v1/soundboard/server/1/categories/8",
  ]);
});

test("manager search autofocuses, reveals collapsed matches, and restores collapsed categories after clearing", async ({
  page,
}) => {
  const { settings } = await openManager(page);
  const search = settings.getByRole("textbox", { name: "Search sounds", exact: true });
  await expect(search).toBeFocused();
  const reactions = settings.getByRole("region", { name: "Reactions category", exact: true });
  const header = reactions.getByRole("button", { name: "Reactions 1", exact: true });
  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await expect(reactions.getByRole("button", { name: "Edit Airhorn", exact: true })).toHaveCount(0);
  await search.fill("aIRho");
  await expect(reactions.getByRole("button", { name: "Edit Airhorn", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Edit Applause", exact: true })).toHaveCount(0);
  await search.fill("reactions");
  await expect(reactions.getByRole("button", { name: "Edit Airhorn", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Clear sound search", exact: true }).click();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await search.fill("no such sound");
  await expect(settings.getByText("No sounds or categories match your search.", { exact: true })).toBeVisible();
});

test("a failed category save keeps the editable name and can be retried", async ({ page }) => {
  const { settings } = await openManager(page);
  await settings.getByRole("button", { name: "Add category", exact: true }).click();
  const form = settings.getByRole("form", { name: "Add sound category" });
  const name = form.getByLabel("Category name", { exact: true });
  await name.fill("Duplicate");
  await form.getByRole("button", { name: "Save category", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("already a category");
  await expect(name).toHaveValue("Duplicate");
  await name.fill("New category");
  await form.getByRole("button", { name: "Save category", exact: true }).click();
  await expect(settings.getByRole("region", { name: "New category category", exact: true })).toBeVisible();
});

test("managers drag sounds between categories and reorder categories, Uncategorized included", async ({ page }) => {
  const { settings, writes } = await openManager(page);
  const order = () =>
    settings
      .locator("section[aria-label$=' category']")
      .evaluateAll((sections) => sections.map((section) => section.getAttribute("aria-label")));
  expect(await order()).toEqual(["Reactions category", "Uncategorized category"]);

  const reactions = settings.getByRole("region", { name: "Reactions category", exact: true });
  await settings
    .getByRole("listitem", { name: "Applause", exact: true })
    .dragTo(reactions.getByRole("button", { name: "Reactions 1", exact: true }));
  await expect(reactions.getByRole("button", { name: "Edit Applause", exact: true })).toBeVisible();
  expect(writes.find((write) => write.path.endsWith("/1/2"))?.body).toEqual({ categoryId: 7 });

  await settings
    .getByRole("button", { name: "Move Uncategorized category (Alt+Up or Alt+Down)", exact: true })
    .press("Alt+ArrowUp");
  await expect.poll(order).toEqual(["Uncategorized category", "Reactions category"]);
  expect(writes.at(-1)).toMatchObject({ method: "PUT", body: { order: [null, 7] } });

  await settings
    .getByRole("button", { name: "Move Reactions category (Alt+Up or Alt+Down)", exact: true })
    .dragTo(settings.getByRole("button", { name: "Uncategorized 0", exact: true }), {
      targetPosition: { x: 10, y: 2 },
    });
  await expect.poll(order).toEqual(["Reactions category", "Uncategorized category"]);
  expect(writes.at(-1)).toMatchObject({ method: "PUT", body: { order: [7, null] } });

  await settings.getByRole("listitem", { name: "Applause", exact: true }).press("Alt+ArrowDown");
  await expect(
    settings
      .getByRole("region", { name: "Uncategorized category", exact: true })
      .getByRole("button", { name: "Edit Applause", exact: true }),
  ).toBeVisible();
  expect(writes.at(-1)?.body).toEqual({ categoryId: null });
});

test("sound rows preview with a separate play and stop button and have no copy link", async ({ page }) => {
  const { settings } = await openManager(page);
  const row = settings.getByRole("listitem", { name: "Airhorn", exact: true });
  await expect(row.getByRole("button", { name: /copy/i })).toHaveCount(0);
  await expect(row.getByRole("link")).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Preview Airhorn", exact: true })).toBeVisible();
  await expect(row.locator("[data-sound-emoji]")).not.toHaveAttribute("role", "button");
});
