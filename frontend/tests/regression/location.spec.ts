import { expect, test, type Locator, type Page } from "./test";

const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
  "base64",
);

async function openPicker(page: Page) {
  await page.getByRole("button", { name: "add to message", exact: true }).click();
  await page.getByRole("menuitem", { name: "Share location" }).click();
  const dialog = page.getByRole("dialog", { name: "Drop a location pin" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function markerTip(dialog: Locator) {
  const rect = await dialog.locator('[aria-label="Selected location"]').boundingBox();
  expect(rect).not.toBeNull();
  return { x: rect!.x + rect!.width / 2, y: rect!.y + rect!.height };
}

async function pageGeometry(dialog: Locator) {
  return dialog.evaluate((element) => ({
    scrollTop: element.scrollTop,
    pageScrollY: window.scrollY,
    viewportScale: window.visualViewport?.scale,
    devicePixelRatio: window.devicePixelRatio,
    innerWidth: window.innerWidth,
  }));
}

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  // Tests never download public map tiles; the production viewport uses normal cached images.
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: pixel }),
  );
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
});

test("a map pin inserts a link into the draft without sending and can be undone", async ({ page }) => {
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("Meet here");
  const dialog = await openPicker(page);
  await expect(dialog.getByRole("button", { name: "Insert location", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("link", { name: "© OpenStreetMap contributors" })).toHaveAttribute(
    "href",
    "https://www.openstreetmap.org/copyright",
  );
  const map = dialog.getByRole("application");
  await map.click({ position: { x: 180, y: 120 } });
  await expect(dialog.getByRole("button", { name: "Insert location", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Insert location", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toContainText("Meet here https://www.openstreetmap.org/?mlat=");
  const draft = await input.innerText();
  const url = new URL(draft.slice(draft.indexOf("https://")).trim());
  expect(url.hash).toMatch(/^#map=2\//);
  await expect(page.locator("[data-message-id]")).toHaveCount(2);
  await input.press("Control+z");
  await expect(input).toHaveText("Meet here");
});

test("map panning and zooming work with the keyboard and cancel leaves the draft untouched", async ({ page }) => {
  const input = page.getByRole("textbox", { name: "message #channel-10", exact: true });
  await input.fill("Keep this draft");
  const dialog = await openPicker(page);
  const map = dialog.getByRole("application");
  await map.focus();
  await map.press("ArrowRight");
  await map.press("+");
  await expect(dialog.getByText(/Zoom 3/)).toBeVisible();
  await map.press("Enter");
  await expect(dialog.getByText("0.000000, 28.125000", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(input).toHaveText("Keep this draft");
  await expect(input).toBeFocused();
});

test("current location is requested explicitly and pins its coordinates in a direct message", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: -31.9505, longitude: 115.8605 });
  await page.evaluate(async () => {
    const data = (window as any).regression.data;
    data.selectServer(null);
    await data.selectChannel(30);
  });
  const input = page.getByRole("textbox", { name: "message channel-30", exact: true });
  await expect(input).toBeVisible();
  const dialog = await openPicker(page);
  await dialog.getByRole("button", { name: "Use my location", exact: true }).click();
  await expect(dialog.getByText("-31.950500, 115.860500", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Insert location", exact: true }).click();
  const url = new URL((await input.innerText()).trim());
  expect(url.origin).toBe("https://www.openstreetmap.org");
  expect(url.searchParams.get("mlat")).toBe("-31.950500");
  expect(url.searchParams.get("mlon")).toBe("115.860500");
  expect(url.searchParams.get("refract_zoom")).toBe("15");
  expect(url.searchParams.get("refract_view")).toMatch(/^\d+x\d+$/);
  expect(url.hash).toBe("#map=15/-31.950500/115.860500");
});

test("wheel and trackpad pinch zoom around the pointer while the short modal scrolls outside the map", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 540 });
  const dialog = await openPicker(page);
  const map = dialog.getByRole("application");
  await map.hover();
  const mapRect = (await map.boundingBox())!;
  const point = { x: mapRect.width / 2 + 45, y: mapRect.height / 2 - 25 };
  await map.click({ position: point });
  const coordinates = await dialog.locator('[aria-live="polite"]').innerText();
  const initialTip = await markerTip(dialog);
  const geometry = await pageGeometry(dialog);

  // The click may scroll a short modal; use the pin's final screen position.
  await page.mouse.move(initialTip.x, initialTip.y);
  await page.mouse.wheel(0, -300);
  await expect(dialog.getByText(/Zoom 3 ·/)).toBeVisible();
  let actualTip = await markerTip(dialog);
  expect(Math.abs(actualTip.x - initialTip.x)).toBeLessThan(2);
  expect(Math.abs(actualTip.y - initialTip.y)).toBeLessThan(2);

  // A downward wheel would move an overflowing modal if the map did not consume it.
  await page.mouse.wheel(0, 150);
  await expect(dialog.getByText(/Zoom 2\.5 ·/)).toBeVisible();
  await expect.poll(() => pageGeometry(dialog)).toEqual(geometry);

  // Chromium sends a trackpad pinch as Ctrl+wheel; the page must keep its own scale.
  await page.keyboard.down("Control");
  try {
    await page.mouse.wheel(0, -100);
  } finally {
    await page.keyboard.up("Control");
  }
  await expect(dialog.getByText(/Zoom 3\.5 ·/)).toBeVisible();
  await expect.poll(() => pageGeometry(dialog)).toEqual(geometry);
  actualTip = await markerTip(dialog);
  expect(Math.abs(actualTip.x - initialTip.x)).toBeLessThan(2);
  expect(Math.abs(actualTip.y - initialTip.y)).toBeLessThan(2);
  await expect(dialog.locator('[aria-live="polite"]')).toHaveText(coordinates);

  await dialog.getByRole("heading", { name: "Drop a location pin" }).hover();
  // Hovering the heading can scroll it into view after the map has focused.
  // Measure from that position, with room left for the outside-map wheel.
  const outsideScroll = await dialog.evaluate((element) => ({
    top: element.scrollTop,
    max: element.scrollHeight - element.clientHeight,
  }));
  expect(outsideScroll.top).toBeLessThan(outsideScroll.max);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => dialog.evaluate((element) => element.scrollTop)).toBeGreaterThan(outsideScroll.top);
});

test("native two-finger pinches zoom and pan the map without page zoom or accidental pins", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 640, height: 740 });
  const session = await context.newCDPSession(page);
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const dialog = await openPicker(page);
  const map = dialog.getByRole("application");
  // CDP bypasses Playwright's actionability checks, so settle the opening animation first.
  await map.hover();
  const mapRect = (await map.boundingBox())!;
  const centre = { x: mapRect.x + mapRect.width / 2 + 35, y: mapRect.y + mapRect.height / 2 - 15 };
  const points = (distance: number, dx = 0, dy = 0) => [
    { id: 1, x: centre.x + dx - distance / 2, y: centre.y + dy },
    { id: 2, x: centre.x + dx + distance / 2, y: centre.y + dy },
  ];
  const geometry = await pageGeometry(dialog);
  let touchActive = false;
  try {
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(80) });
    touchActive = true;
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(120) });
    await expect(dialog.getByText(/Zoom 2\.6 ·/)).toBeVisible();
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(160) });
    await expect(dialog.getByText(/Zoom 3 ·/)).toBeVisible();
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    touchActive = false;
    await expect(dialog.getByRole("button", { name: "Insert location", exact: true })).toBeDisabled();
    await expect.poll(() => pageGeometry(dialog)).toEqual(geometry);

    await map.click({ position: { x: centre.x - mapRect.x, y: centre.y - mapRect.y } });
    const coordinates = await dialog.locator('[aria-live="polite"]').innerText();
    const initialTip = await markerTip(dialog);
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(80) });
    touchActive = true;
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(160, 25, 15) });
    await expect(dialog.getByText(/Zoom 4 ·/)).toBeVisible();
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    touchActive = false;
    const movedTip = await markerTip(dialog);
    expect(Math.abs(movedTip.x - initialTip.x - 25)).toBeLessThan(2);
    expect(Math.abs(movedTip.y - initialTip.y - 15)).toBeLessThan(2);
    await expect(dialog.locator('[aria-live="polite"]')).toHaveText(coordinates);
    await expect.poll(() => pageGeometry(dialog)).toEqual(geometry);
  } finally {
    if (touchActive) await session.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await session.detach();
  }
});
