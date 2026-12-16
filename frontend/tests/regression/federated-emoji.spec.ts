import { expect, test } from "./test";

const GUID = "media:remote.example:11111111-1111-4111-8111-111111111111";
const TOKEN = `<emoji:grinning_custom:${GUID}:gif>`;
const PATH = `/api/v1/media/custom_emoji/${encodeURIComponent(GUID)}`;
const PIXEL_GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

test("a federated emoji keeps its source image when a local pack has the same name", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.route(`**${PATH}`, (route) => route.fulfill({ contentType: "image/gif", body: PIXEL_GIF }));
  await page.goto("/tests/regression/index.html?composer&emojiPacks");
  await expect(page.locator('[contenteditable="true"]')).toBeVisible();
  await page.evaluate((content) => (window as any).regression.emit(5001, 10, 2, undefined, { content }), TOKEN);
  const image = page.locator(`img[src$="${PATH}"]`);
  await expect(image).toHaveCount(1);
  await expect(image).toHaveAttribute("alt", ":grinning_custom:");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBe(1);
});

test("unavailable and legacy remote emoji show their label without a local substitution", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?emojiPacks");
  const input = page.locator('[contenteditable="true"]');
  await expect(input).toBeVisible();
  await input.fill(TOKEN);
  const rendered = page.getByTestId("rendered-message");
  await expect(rendered).toHaveText(":grinning_custom:");
  await expect(rendered.locator("img")).toHaveCount(0);
  await input.fill("<emoji:grinning_custom:unavailable>");
  await expect(rendered).toHaveText(":grinning_custom:");
  await expect(rendered.locator("img")).toHaveCount(0);
});

test("portable emoji inside code and escaped text remain literal", async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html");
  const input = page.locator('[contenteditable="true"]');
  await expect(input).toBeVisible();
  await input.fill(`\`${TOKEN}\` \\${TOKEN}`);
  const rendered = page.getByTestId("rendered-message");
  await expect(rendered.locator("img")).toHaveCount(0);
  await expect(rendered).toContainText(TOKEN);
});
