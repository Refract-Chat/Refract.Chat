import { readFile } from "node:fs/promises";
import { expect, test } from "./test";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0b8AAAAASUVORK5CYII=",
  "base64",
);

for (const refreshFails of [false, true]) {
  test(`partial emoji imports keep completed results and release busy state${refreshFails ? " when refresh fails" : " after refresh"}`, async ({
    page,
  }) => {
    const uploaded: string[] = [];
    let listRefreshes = 0;
    const packs = [
      {
        id: 1,
        name: "Imported",
        slug: "imported",
        emojis: [
          {
            id: 1,
            name: "first",
            media: { url: `data:image/png;base64,${png.toString("base64")}` },
          },
        ],
      },
    ];
    await page.route("**/api/v1/emoji", async (route) => {
      const afterImport = uploaded.length > 0;
      if (afterImport) listRefreshes++;
      if (afterImport && refreshFails) {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            success: false,
            error: { code: "internal_server_error", message: "The emoji list is temporarily unavailable." },
          }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: true, packs: afterImport ? packs : [] }),
        });
      }
    });
    await page.route("**/api/v1/emoji/import?**", async (route) => {
      const request = route.request();
      const query = new URL(request.url()).searchParams;
      const filename = query.get("filename")!;
      uploaded.push(filename);
      expect(request.headers().authorization).toBe("Bearer emoji-regression-session");
      expect(request.headers()["content-type"]).toBe("application/octet-stream");
      expect(query.get("kind")).toBe("image");
      expect(request.postDataBuffer()).toEqual(png);
      if (filename === "first.png") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            success: true,
            imported: ["first"],
            skippedExisting: [],
            skippedInvalid: [],
            packName: "Imported",
            packs,
          }),
        });
      } else {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            success: false,
            error: { code: "internal_server_error", message: "Image storage is temporarily unavailable." },
          }),
        });
      }
    });
    await page.goto("/tests/regression/index.html?emojiImport");
    await page.waitForFunction(
      () => (window as any).regression.data && !(window as any).regression.data.isLoadingInitialData,
    );
    await expect(page.getByText("no emoji packs yet - import one above")).toBeVisible();
    await page
      .locator('input[type="file"]')
      .setInputFiles(
        ["first.png", "second.png", "third.png"].map((name) => ({ name, mimeType: "image/png", buffer: png })),
      );

    await expect(page.getByText(/Upload stopped at second\.png/)).toContainText("2 file(s) were not confirmed");
    await expect(page.getByText(/Upload stopped at second\.png/)).toContainText("Completed imports were kept");
    await expect(page.getByText("added 1 to Imported", { exact: true })).toBeVisible();
    await expect(page.getByText(":first:", { exact: true })).toBeVisible();
    await expect(page.getByText("drop a .zip pack, or images, to import", { exact: true })).toBeVisible();
    await expect(page.getByText("importing...", { exact: true })).toHaveCount(0);
    expect(uploaded).toEqual(["first.png", "second.png"]);
    expect(listRefreshes).toBe(1);
    if (!refreshFails) {
      await expect(page.getByText("1 custom emoji across 1 pack", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Imported 1", exact: true }).click();
      await expect(page.getByRole("img", { name: ":first:" })).toBeVisible();
    }
  });
}

test("imports can be added to an existing pack, and a pack downloads as a zip", async ({ page }) => {
  const exported = Buffer.from("zip archive bytes");
  const imports: URLSearchParams[] = [];
  const packs = [
    {
      id: 4,
      name: "Cats",
      slug: "cats",
      emojis: [{ id: 1, name: "cat-wave", media: { url: `data:image/png;base64,${png.toString("base64")}` } }],
    },
  ];
  const ok = (body: object) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/v1/emoji", (route) => route.fulfill(ok({ success: true, packs })));
  await page.route("**/api/v1/emoji/import?**", (route) => {
    imports.push(new URL(route.request().url()).searchParams);
    return route.fulfill(
      ok({ success: true, imported: ["cat-nod"], skippedExisting: [], skippedInvalid: [], packName: "Cats", packs }),
    );
  });
  await page.route("**/api/v1/emoji/pack/4/export", (route) =>
    route.fulfill({ status: 200, contentType: "application/zip", body: exported }),
  );
  await page.goto("/tests/regression/index.html?emojiImport");
  await page.waitForFunction(
    () => (window as any).regression.data && !(window as any).regression.data.isLoadingInitialData,
  );

  await page.getByRole("combobox", { name: "pack to import into" }).click();
  await page.getByRole("option", { name: "Cats", exact: true }).click();
  await expect(page.getByText("drop a .zip pack, or images, to add to Cats", { exact: true })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles([
    { name: "cat-nod.png", mimeType: "image/png", buffer: png },
    { name: "more-cats.zip", mimeType: "application/zip", buffer: exported },
  ]);
  await expect(page.getByText("added 2 to Cats", { exact: true })).toBeVisible();
  expect(imports.map((query) => [query.get("kind"), query.get("packId"), query.get("packName")])).toEqual([
    ["archive", "4", null],
    ["image", "4", null],
  ]);

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "export Cats", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("Cats.zip");
  expect(await readFile((await file.path())!)).toEqual(exported);
});
