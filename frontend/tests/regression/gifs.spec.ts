import { expect, test, type Page } from "./test";
import { clockTest, observeTimeouts } from "./clock";

// a real, tiny gif, so load events fire and a still frame can be taken
const PIXEL_GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

/** a one-pixel GIF of two frames, `delay` hundredths of a second each, looping forever */
function animatedGif(delay: number): Buffer {
  const frame = [0x21, 0xf9, 4, 0, delay, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 1, 0x4c, 0];
  return Buffer.from([
    ...Buffer.from("GIF89a"),
    ...[1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255],
    ...[0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0],
    ...frame,
    ...frame,
    0x3b,
  ]);
}

async function open(page: Page, query = "?gifs") {
  await page.route("**/api/**", (route) => route.abort());
  // the real media host is never reached from a test
  await page.route("https://static.klipy.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/gif", body: PIXEL_GIF }),
  );
  await page.goto(`/tests/regression/index.html${query}`);
  await expect(page.getByTestId("messages")).toContainText("1000");
}

test("the GIF button only appears when the instance offers GIF search", async ({ page }) => {
  await open(page, "");
  await expect(page.locator('[contenteditable="true"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "add GIF" })).toHaveCount(0);
});

test("received GIFs and edit previews load directly from their provider with GIF search disabled", async ({ page }) => {
  await open(page, "");
  const mediaPath = "https://remote-gifs.example.test/media-files/reactions/face.webp";
  const mediaRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url() === mediaPath) mediaRequests.push(request.resourceType());
  });
  await page.route(mediaPath, (route) => route.fulfill({ status: 200, contentType: "image/gif", body: PIXEL_GIF }));
  const input = page.locator('[contenteditable="true"]');
  await input.fill("<gif:gifgooder@remote-gifs.example.test/reactions/face.webp:320x240>");
  await expect(page.getByRole("button", { name: "add GIF" })).toHaveCount(0);
  await expect(input.locator("img[data-gif-token]")).toHaveAttribute("src", mediaPath);
  const received = page.getByTestId("rendered-message").locator('img[alt="GIF"]');
  await expect(received).toHaveAttribute("src", mediaPath);
  await expect.poll(() => received.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1);
  await page.getByTestId("rendered-message").getByRole("button", { name: "Pause GIF" }).click();
  await expect(page.getByTestId("rendered-message").getByRole("img", { name: "GIF, paused" })).toBeVisible();
  expect(mediaRequests.length).toBeGreaterThan(0);
  expect(mediaRequests.every((type) => type === "image")).toBe(true);
});

test("federated Refract GIF tags render native images from their media paths", async ({ page }) => {
  const gifs = [
    { path: "default/deploy-button.webp", size: "498x345" },
    {
      path: "default/reactiongifs-hypnotoadized-homer-the-simpsons-f-dbcf568028124bca.webp",
      size: "450x300",
    },
  ].map(({ path, size }) => ({
    token: `<gif:gifgooder@gif.refract.chat/${path}:${size}>`,
    url: `https://gif.refract.chat/media-files/${path}`,
  }));
  const mediaRequests: { url: string; type: string }[] = [];
  page.on("request", (request) => {
    if (gifs.some((gif) => gif.url === request.url())) {
      mediaRequests.push({ url: request.url(), type: request.resourceType() });
    }
  });
  for (const gif of gifs) {
    await page.route(gif.url, (route) => route.fulfill({ status: 200, contentType: "image/gif", body: PIXEL_GIF }));
  }
  await open(page, "");

  const content = gifs.map((gif) => gif.token).join("\n");
  const input = page.locator('[contenteditable="true"]');
  await input.fill(gifs[0].token);
  await input.press("End");
  await input.press("Shift+Enter");
  await page.keyboard.insertText(gifs[1].token);
  await expect(page.getByTestId("draft")).toHaveJSProperty("textContent", content);
  const previews = input.locator("img[data-gif-token]");
  const rendered = page.getByTestId("rendered-message");
  const images = rendered.locator('img[alt="GIF"]');
  await expect(previews).toHaveCount(2);
  await expect(images).toHaveCount(2);
  await expect(rendered).not.toContainText("<gif:");
  for (const [index, gif] of gifs.entries()) {
    await expect(previews.nth(index)).toHaveAttribute("data-gif-token", gif.token);
    await expect(previews.nth(index)).toHaveAttribute("src", gif.url);
    await expect(images.nth(index)).toHaveAttribute("src", gif.url);
    await expect.poll(() => images.nth(index).evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1);
    expect(mediaRequests.some((request) => request.url === gif.url)).toBe(true);
  }
  expect(mediaRequests.every((request) => request.type === "image")).toBe(true);
});

test("a picked GIF goes in inline, and typing carries on around it", async ({ page }) => {
  await open(page);
  const input = page.locator('[contenteditable="true"]');

  await input.fill("hello");
  await page.getByRole("button", { name: "add GIF" }).click();

  // trending shows before anything is typed, playing in the preview
  await expect(page.getByText("Trending")).toBeVisible();
  await expect(page.getByText("Powered by KLIPY")).toBeVisible();
  await page.getByRole("button", { name: "trend1 gif" }).click();

  await expect(page.getByText("Powered by KLIPY")).toHaveCount(0);
  await expect(page.getByTestId("draft")).toHaveText("hello <gif:klipy/ii/test/trend1.gif:356x200> ");
  await expect(input.locator("img[data-gif-token]")).toHaveAttribute(
    "src",
    "https://static.klipy.com/ii/test/trend1.gif",
  );

  // the composer has the caret back, just after the GIF
  await expect(input).toBeFocused();
  await page.keyboard.type("there");
  await expect(page.getByTestId("draft")).toHaveText("hello <gif:klipy/ii/test/trend1.gif:356x200> there");

  const rendered = page.getByTestId("rendered-message");
  await expect(rendered).toContainText("hello");
  await expect(rendered).toContainText("there");
  await expect(rendered.locator('img[alt="GIF"]')).toHaveAttribute(
    "src",
    "https://static.klipy.com/ii/test/trend1.gif",
  );
});

test("searching replaces trending, and enter picks the top result", async ({ page }) => {
  await open(page);

  await page.getByRole("button", { name: "add GIF" }).click();
  const search = page.getByRole("textbox", { name: "search GIFs" });
  await search.fill("cat");

  await expect(page.getByRole("button", { name: "cat1 gif" })).toBeVisible();
  await expect(page.getByRole("button", { name: "trend1 gif" })).toHaveCount(0);
  await search.press("Enter");

  await expect(page.getByTestId("draft")).toHaveText("<gif:klipy/ii/test/cat1.gif:356x200> ");
  // one search for the whole word, not one per letter
  expect(await page.evaluate(() => (window as any).regression.gifSearches)).toEqual(["cat"]);
});

test("backspace removes a GIF as a whole", async ({ page }) => {
  await open(page);
  const input = page.locator('[contenteditable="true"]');

  await input.fill("hi");
  await page.getByRole("button", { name: "add GIF" }).click();
  await page.getByRole("button", { name: "trend2 gif" }).click();
  // The picker restores focus on the next animation frame. Keyboard events
  // sent before that frame go to the closing picker, not the composer.
  await expect(input).toBeFocused();
  await expect(page.getByTestId("draft")).toHaveJSProperty("textContent", "hi <gif:klipy/ii/test/trend2.gif:356x200> ");

  // the trailing space, then the GIF
  await page.keyboard.press("Backspace");
  await expect(page.getByTestId("draft")).toHaveJSProperty("textContent", "hi <gif:klipy/ii/test/trend2.gif:356x200>");
  await page.keyboard.press("Backspace");
  await expect(page.getByTestId("draft")).toHaveText("hi ");
  await expect(input.locator("img[data-gif-token]")).toHaveCount(0);
});

for (const { key, before, after } of [
  { key: "Backspace", before: "before ", after: " after" },
  { key: "Delete", before: "before ", after: " after" },
  { key: "Delete", before: "", after: " after" },
  { key: "Backspace", before: "before ", after: "" },
]) {
  test(`${key} removes a GIF at a DOM boundary (${before ? "prefix" : "start"}, ${after ? "suffix" : "end"})`, async ({
    page,
  }) => {
    await open(page);
    const input = page.locator('[contenteditable="true"]');
    await input.fill(`${before}<gif:klipy/ii/test/trend1.gif:356x200>${after}`);
    await expect(input.locator("img[data-gif-token]")).toHaveCount(1);
    // Exercise element-container selections, not just offsets in text nodes.
    await input.evaluate((element, key) => {
      const gif = element.querySelector("img[data-gif-token]")!;
      const range = document.createRange();
      if (key === "Backspace") range.setStartAfter(gif);
      else range.setStartBefore(gif);
      range.collapse(true);
      element.focus();
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    }, key);

    await page.keyboard.press(key);
    await expect(input.locator("img[data-gif-token]")).toHaveCount(0);
    await expect(page.getByTestId("draft")).toHaveJSProperty("textContent", before + after);
    await page.keyboard.type("x");
    await expect(page.getByTestId("draft")).toHaveJSProperty("textContent", `${before}x${after}`);
  });
}

test("an underscore before a GIF cannot close inside its path", async ({ page }) => {
  await open(page);
  const input = page.locator('[contenteditable="true"]');

  await input.fill("_look <gif:klipy/ii/a_.gif:10x10>");
  const rendered = page.getByTestId("rendered-message");
  await expect(rendered.locator('img[alt="GIF"]')).toHaveAttribute("src", "https://static.klipy.com/ii/a_.gif");
  await expect(rendered.locator("em")).toHaveCount(0);
});

test("with autoplay off a GIF shows its first frame and plays on hover", async ({ page }) => {
  await open(page, "?gifs&stillGifs");

  await page.getByRole("button", { name: "add GIF" }).click();
  await page.getByRole("button", { name: "trend1 gif" }).click();

  const rendered = page.getByTestId("rendered-message");
  const still = rendered.getByRole("img", { name: "GIF, paused" });
  await expect(still).toBeVisible();
  await expect(rendered).toContainText("GIF");
  // once the still is taken, the animation is not kept running underneath it
  await expect(rendered.locator('img[alt="GIF"]')).toHaveCount(0);

  await still.hover();
  await expect(rendered.locator('img[alt="GIF"]')).toBeVisible();
  await expect(rendered.getByRole("img", { name: "GIF, paused" })).toHaveCount(0);
});

clockTest("a GIF stops after five times through, and a click pauses it and plays it again", async ({ page }) => {
  await open(page);
  // as KLIPY serves it: readable from the page, so how long it plays can be read
  await page.route("https://static.klipy.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/gif",
      headers: { "access-control-allow-origin": "*" },
      body: animatedGif(20),
    }),
  );

  // Loading the image and reading its animation timing are separate async
  // operations. Observe the real timer registration so time advances only
  // once both have reached the component's playback effect.
  const timers = await observeTimeouts(page, 2000);

  await page.getByRole("button", { name: "add GIF" }).click();
  await page.getByRole("button", { name: "trend1 gif" }).click();

  const rendered = page.getByTestId("rendered-message");
  const playingImage = rendered.locator('img[alt="GIF"]');
  const still = rendered.getByRole("img", { name: "GIF, paused" });
  await expect(playingImage).toBeVisible();
  await expect(still).toHaveCount(0);
  await expect.poll(() => timers.evaluate((scheduled) => scheduled.length)).toBeGreaterThan(0);

  // Two 200ms frames, played five times: do not stop early, and do not
  // silently accept the 15s fallback when parsing the GIF's timing breaks.
  await page.clock.runFor(1999);
  await expect(playingImage).toBeVisible();
  await expect(still).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(still).toBeVisible();
  await expect(playingImage).toHaveCount(0);
  await expect(rendered.getByRole("button", { name: "Play GIF" })).toBeVisible();

  // a click plays it again, from the beginning, and another pauses it there
  await still.click();
  await expect(playingImage).toBeVisible();
  await expect(rendered.getByRole("button", { name: "Pause GIF" })).toHaveCount(1);
  await playingImage.click();
  await expect(still).toBeVisible();
  await expect(playingImage).toHaveCount(0);

  // the corner badge is the same control, for the keyboard
  await rendered.getByRole("button", { name: "Play GIF" }).press("Enter");
  await expect(playingImage).toBeVisible();
  await rendered.getByRole("button", { name: "Pause GIF" }).press("Enter");
  await expect(still).toBeVisible();
});
