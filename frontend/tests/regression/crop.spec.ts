import { expect, test, type Page } from "./test";

/**
 * Framing a picture before it is uploaded. The harness picture is 600×300,
 * red on the left half and blue on the right; a square frame is 360px across,
 * so the picture starts at 1.2× and the frame keeps its middle 300×300.
 */
async function open(page: Page, query = "") {
  await page.goto(`/tests/regression/crop.html${query}`);
  await page.getByRole("button", { name: "Choose picture" }).click();
  await expect(page.getByRole("button", { name: "Apply" })).toBeEnabled();
}

async function apply(page: Page) {
  const before = Number(await page.getByTestId("applied").textContent());
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("applied")).toHaveText(String(before + 1));
  return page.evaluate(() => (window as any).cropProbe.results.at(-1));
}

const frame = (page: Page) => page.getByRole("application", { name: /Picture position/ });

const middleColour = (page: Page, url: string) =>
  page.evaluate((previewUrl) => (window as any).cropProbe.middleColour(previewUrl), url);

test("starts centred, filling the frame", async ({ page }) => {
  await open(page);
  const { crop, preview } = await apply(page);
  expect(crop).toEqual({ x: 150, y: 0, width: 300, height: 300 });
  expect(preview).toMatch(/^blob:/);
});

test("dragging moves what is kept, but never past the picture's edge", async ({ page }) => {
  await open(page);
  const box = (await frame(page).boundingBox())!;
  const drag = async (dx: number) => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
  };

  // far to the right: the picture's left edge stops at the frame's
  await drag(500);
  const left = await apply(page);
  expect(left.crop).toEqual({ x: 0, y: 0, width: 300, height: 300 });
  expect(await middleColour(page, left.preview)).toEqual([255, 0, 0]);

  await page.getByRole("button", { name: "Choose picture" }).click();
  await expect(page.getByRole("button", { name: "Apply" })).toBeEnabled();
  await drag(-500);
  const right = await apply(page);
  expect(right.crop).toEqual({ x: 300, y: 0, width: 300, height: 300 });
  expect(await middleColour(page, right.preview)).toEqual([0, 0, 255]);
});

test("zooming in keeps less of the picture, around the middle", async ({ page }) => {
  await open(page);
  await frame(page).focus();
  await page.keyboard.press("+");
  const { crop } = await apply(page);
  expect(crop.width).toBeLessThan(300);
  expect(crop.width).toBe(crop.height);
  // still centred on the middle of the picture
  expect(Math.abs(crop.x + crop.width / 2 - 300)).toBeLessThanOrEqual(1);
  expect(Math.abs(crop.y + crop.height / 2 - 150)).toBeLessThanOrEqual(1);
});

test("the zoom slider and arrow keys work without a mouse", async ({ page }) => {
  await open(page);
  await page.getByRole("slider", { name: "Zoom" }).focus();
  await page.keyboard.press("End");
  await frame(page).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  const { crop } = await apply(page);
  // five times zoom keeps a fifth of the height
  expect(crop.height).toBe(60);
  expect(crop.x).toBeGreaterThan(300 - 30);
});

test("a banner is framed at three to one", async ({ page }) => {
  await open(page, "?aspect=3");
  const { crop } = await apply(page);
  expect(crop).toEqual({ x: 0, y: 50, width: 600, height: 200 });
});

test("a profile picture's frame shows the shape it will be", async ({ page }) => {
  await open(page, "?shape=hexagon");
  await expect(frame(page).locator('svg path[fill-rule="evenodd"]')).toHaveCount(1);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("button", { name: "Apply" })).toHaveCount(0);
});

test("a quarter turn spins the picture about its centre and still fills the frame", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Rotate a quarter turn right" }).click();
  // clockwise, the red left half is now the top: dragging down stops with that at the frame's top
  const box = (await frame(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 500, { steps: 6 });
  await page.mouse.up();
  const top = await apply(page);
  expect(top.crop).toEqual({ x: 0, y: 0, width: 300, height: 300, rotation: 90 });
  expect(await middleColour(page, top.preview)).toEqual([255, 0, 0]);

  await page.getByRole("button", { name: "Choose picture" }).click();
  await expect(page.getByRole("button", { name: "Apply" })).toBeEnabled();
  // a new picture starts upright; a quarter turn left puts the blue right half at the top
  await page.getByRole("button", { name: "Rotate a quarter turn left" }).click();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 500, { steps: 6 });
  await page.mouse.up();
  const turnedLeft = await apply(page);
  expect(turnedLeft.crop).toEqual({ x: 0, y: 0, width: 300, height: 300, rotation: 270 });
  expect(await middleColour(page, turnedLeft.preview)).toEqual([0, 0, 255]);
});

test("the rotation slider turns by degrees without resizing, and straightens again", async ({ page }) => {
  await open(page);
  const picture = frame(page).locator("img");
  const scaleOf = async () => /scale\(([\d.]+)\)/.exec((await picture.getAttribute("style")) ?? "")?.[1];
  const upright = await scaleOf();
  const slider = page.getByRole("slider", { name: "Rotation" });
  await slider.focus();
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("ArrowRight");
    // turning never zooms: the picture stays the size it was
    expect(await scaleOf()).toBe(upright);
  }
  await expect(slider).toHaveAttribute("aria-valuenow", "20");
  await expect(picture).toHaveAttribute("style", /rotate\(20deg\)/);
  // tilted, the picture no longer covers a square frame: it can be saved with those corners blank
  const blank = await apply(page);
  expect(blank.crop).toMatchObject({ width: 300, height: 300, rotation: 20 });
  expect(await page.evaluate((url) => (window as any).cropProbe.cornerAlphas(url), blank.preview)).toContain(0);

  // or zoomed in until it fills the frame
  await page.getByRole("button", { name: "Choose picture" }).click();
  await expect(page.getByRole("button", { name: "Apply" })).toBeEnabled();
  await slider.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const turned = await apply(page);
  expect(turned.crop.rotation).toBe(20);
  expect(turned.crop.width).toBe(turned.crop.height);
  expect(turned.crop.width).toBeLessThan(300);
  // 600×300 turned 20° sits in a 667×488 box, and the frame stays on the picture's centre
  expect(Math.abs(turned.crop.x + turned.crop.width / 2 - 667 / 2)).toBeLessThanOrEqual(1);
  expect(Math.abs(turned.crop.y + turned.crop.height / 2 - 488 / 2)).toBeLessThanOrEqual(1);
  // no empty corner of the turned picture's box is inside the frame
  expect(await page.evaluate((url) => (window as any).cropProbe.cornerAlphas(url), turned.preview)).toEqual([
    255, 255, 255, 255,
  ]);

  await page.getByRole("button", { name: "Choose picture" }).click();
  await expect(page.getByRole("button", { name: "Apply" })).toBeEnabled();
  await slider.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuenow", "-20");
  await page.getByRole("button", { name: "Straighten (-20°)" }).click();
  await expect(page.getByRole("button", { name: /Straighten/ })).toHaveCount(0);
  // turning there and back leaves the picture as it started
  expect((await apply(page)).crop).toEqual({ x: 150, y: 0, width: 300, height: 300 });
});

test("a banner can be turned and keeps the space left around it", async ({ page }) => {
  await open(page, "?aspect=3&padding");
  await page.getByRole("button", { name: "Rotate a quarter turn right" }).click();
  await page.getByRole("button", { name: "Fit image" }).click();
  const upright = await apply(page);
  // 300×600 once turned, fitted into the height of a 420×140 frame
  expect(upright.crop).toEqual({ x: -750, y: 0, width: 1800, height: 600, rotation: 90 });
  expect(await page.evaluate((url) => (window as any).cropProbe.cornerAlphas(url), upright.preview)).toEqual([
    0, 0, 0, 0,
  ]);

  await page.getByRole("button", { name: "Choose picture" }).click();
  await expect(page.getByRole("button", { name: "Apply" })).toBeEnabled();
  const slider = page.getByRole("slider", { name: "Rotation" });
  await slider.focus();
  for (let i = 0; i < 45; i++) await page.keyboard.press("ArrowRight");
  await page.getByRole("button", { name: "Fit image" }).click();
  const tilted = await apply(page);
  expect(tilted.crop.rotation).toBe(45);
  // the whole turned picture, 637 pixels tall in its box, is in the frame: its corners hold none of it
  expect(Math.abs(tilted.crop.height - 637)).toBeLessThanOrEqual(1);
  expect(await page.evaluate((url) => (window as any).cropProbe.cornerAlphas(url), tilted.preview)).toEqual([
    0, 0, 0, 0,
  ]);
  expect(await middleColour(page, tilted.preview)).not.toEqual([0, 0, 0]);
});
