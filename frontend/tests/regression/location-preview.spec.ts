import { expect, test, type Locator, type Page } from "./test";

const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
const legacyPin = "https://www.openstreetmap.org/?mlat=0&mlon=45#map=2/0/0";

async function open(page: Page, composer = false) {
  await page.route("**/api/**", (route) => route.abort());
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/gif", body: pixel }),
  );
  await page.goto(`/tests/regression/index.html${composer ? "?composer" : ""}`);
  if (composer) await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  else await expect(page.getByTestId("messages")).toContainText("1000");
  return page.locator('[contenteditable="true"]');
}

async function pinFrame(map: Locator, markerSelector: string) {
  return map.evaluate((element, selector) => {
    const marker = element.querySelector<SVGElement>(selector)!;
    return {
      width: element.clientWidth,
      height: element.clientHeight,
      x: parseFloat(marker.style.left) / element.clientWidth,
      y: parseFloat(marker.style.top) / element.clientHeight,
    };
  }, markerSelector);
}

test("an existing OpenStreetMap pin draws a map beside prose and opens its normal map URL", async ({
  page,
  context,
}) => {
  const input = await open(page);
  await context.route("https://www.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<title>Map</title>" }),
  );
  await input.fill(`Meet here ${legacyPin} after lunch`);
  const message = page.getByTestId("rendered-message");
  const preview = message.locator("[data-location-preview]");
  await expect(preview).toBeVisible();
  await expect(message).toContainText("Meet here");
  await expect(message).toContainText("after lunch");
  await expect(preview.getByRole("link", { name: "© OpenStreetMap contributors" })).toBeVisible();
  const frame = await pinFrame(preview.locator("[data-location-map]"), "[data-location-marker]");
  expect(frame.x).toBeGreaterThan(0.75);
  expect(frame.x).toBeLessThan(0.85);
  expect(frame.y).toBeCloseTo(0.5, 2);
  const link = preview.getByRole("link", { name: /Open location .* in OpenStreetMap/ });
  const destination = (await link.getAttribute("href"))!;
  const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await tab.waitForLoadState();
  expect(tab.url()).toBe(destination);
  expect(new URL(tab.url()).searchParams.get("mlon")).toBe("45.000000");
});

test("code, escaped URLs, labelled links and ordinary links do not load map previews", async ({ page }) => {
  await open(page, true);
  const tileRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith("https://tile.openstreetmap.org/")) tileRequests.push(request.url());
  });
  await page.evaluate((content) => {
    (window as any).regression.emit(9000, 10, 2, undefined, { content });
  }, `\`${legacyPin}\`\n\`\`\`\n${legacyPin}\n\`\`\`\n\\${legacyPin}\n[Map](${legacyPin})\nhttps://example.com/map\nhttps://www.openstreetmap.org.evil.example/?mlat=0&mlon=45#map=2/0/0`);
  const message = page.locator('[data-message-id="9000"]');
  await expect(message.locator("code")).toHaveCount(2);
  await expect(message.getByRole("link", { name: "https://example.com/map" })).toHaveAttribute(
    "href",
    "https://example.com/map",
  );
  await expect(message.locator("[data-location-preview]")).toHaveCount(0);
  expect(tileRequests).toEqual([]);
});

for (const [kind, content] of [
  ["title", `[Map](${legacyPin} "Place")`],
  ["angle destination", `[Map](<${legacyPin}>)`],
  ["URL as its label", `[${legacyPin}](https://example.com/map)`],
]) {
  test(`a labelled map link with a ${kind} stays a link without fetching tiles`, async ({ page }) => {
    await open(page, true);
    const tileRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().startsWith("https://tile.openstreetmap.org/")) tileRequests.push(request.url());
    });
    await page.evaluate((content) => {
      (window as any).regression.emit(9000, 10, 2, undefined, { content });
    }, content);
    const message = page.locator('[data-message-id="9000"]');
    await expect(message).toContainText(legacyPin);
    await expect(message.getByRole("link")).toHaveCount(1);
    await expect(message.getByRole("link")).toHaveAttribute("target", "_blank");
    await expect(message.locator("[data-location-preview]")).toHaveCount(0);
    expect(tileRequests).toEqual([]);
  });
}

test("a spoiler loads no map tiles until it is revealed", async ({ page }) => {
  const input = await open(page);
  const tileRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith("https://tile.openstreetmap.org/")) tileRequests.push(request.url());
  });
  await input.fill(`||**${legacyPin}**||`);
  const message = page.getByTestId("rendered-message");
  const hidden = message.getByRole("button", { name: legacyPin, exact: true });
  await expect(hidden).toBeVisible();
  await expect(message.locator("[data-location-preview]")).toHaveCount(0);
  expect(tileRequests).toEqual([]);
  await hidden.click();
  await expect(message.locator("[data-location-preview]")).toBeVisible();
  await expect.poll(() => tileRequests.length).toBeGreaterThan(0);
});

test("reply snippets keep pin links as compact text without fetching tiles", async ({ page }) => {
  await open(page, true);
  const tileRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith("https://tile.openstreetmap.org/")) tileRequests.push(request.url());
  });
  await page.evaluate((url) => {
    (window as any).regression.emit(9000, 10, 2, undefined, {
      content: "A reply to the pin",
      replyToMessageId: 1000,
      replyTo: {
        id: 1000,
        channelId: 10,
        content: url,
        author: { id: 2, username: "peer" },
        unavailable: false,
        hasAttachments: false,
      },
    });
  }, legacyPin);
  const reference = page.getByRole("button", { name: "Jump to the original message from peer" });
  await expect(reference).toContainText(legacyPin);
  await expect(reference.locator("a, img, [data-location-preview]")).toHaveCount(0);
  expect(tileRequests).toEqual([]);
});
