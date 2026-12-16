import { test, expect, type Page } from "./test";

// A 32x24 VP8 frame in Matroska and a moment of Opus silence in Ogg. Both codecs
// play in Chromium builds without proprietary codecs, as CI's is.
const MKV = Buffer.from(
  "GkXfo6NChoEBQveBAULygQRC84EIQoKIbWF0cm9za2FCh4EEQoWBAhhTgGcBAAAAAAAB8xFNm3TAv4TmS0tSTbuLU6uEFUmpZlOsgaFNu4tTq4QWVK5rU6yBzE27jFOrhBJUw2dTrIIBLk27jFOrhBxTu2tTrIIB1+wBAAAAAAAAUwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFUmpZqa/hEm2L/Iq17GDD0JATYCETGF2ZldBhExhdmZEiYhAWQAAAAAAABZUrmvdv4RBLcGirgEAAAAAAABO14EBc8WIAAAAAAAAAAGcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QF9eEA4JCwgSC6gRiagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ9a/hCJF4nlzc81jwItjxYgAAAAAAAAAAWfImEWjh0VOQ09ERVJEh4tMYXZjIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDAuMTAwMDAwMDAwAB9DtnXJv4Qwl+Jd54EAo76BAACA0AIAnQEqIAAYAABHCIWFiIWEiAICAnWqA/gCCCEc8tD++/Bv/9hn/YZ/2Gf/2Gf/9/qvf1Xv6r/aEBxTu2uXv4RCUsGou4+zgQC3iveBAfGCAYnwgQk=",
  "base64",
);
const OPUS = Buffer.from(
  "T2dnUwACAAAAAAAAAAAAAAAAAAAAAAIotXIBE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAAAAAAABAAAASZW+VAEuT3B1c1RhZ3MGAAAAZmZtcGVnAQAAABQAAABlbmNvZGVyPUxhdmMgbGlib3B1c09nZ1MABHgMAAAAAAAAAAAAAAIAAAAU6RciBAcGBgYIC+Y7I6tgCAissw7GCAissw7GCAissw7G",
  "base64",
);
const attachmentUrl = (last: number) =>
  `/api/v1/media/message_attachment/media:dev.refract.chat:73868a7a-9818-4b29-a731-11805400${last}`;

/**
 * Show these attachments, each served as the octet-stream the API sends for
 * anything it does not know to be passive. A file's `held` promise delays its
 * response until it settles.
 */
async function showAttachments(
  page: Page,
  files: { name: string; size: number; body: Buffer | string; held?: Promise<void> }[],
) {
  const bodies = new Map(files.map((file, index) => [attachmentUrl(1000 + index), file]));
  await page.addInitScript(
    (list) => ((window as any).mediaAttachments = list),
    files.map((file, index) => ({
      url: attachmentUrl(1000 + index),
      filename: file.name,
      extension: file.name.split(".").pop(),
      size: file.size,
      createdAt: null,
    })),
  );
  await page.route("**/api/v1/media/message_attachment/**", async (route) => {
    const file = bodies.get(new URL(route.request().url()).pathname);
    await file?.held;
    await route.fulfill({ status: 200, contentType: "application/octet-stream", body: file?.body });
  });
  await page.goto("/tests/regression/media.html");
}

test("a Matroska video plays in place, as do audio formats beyond mp3, wav and ogg", async ({ page }) => {
  await showAttachments(page, [
    { name: "clip.mkv", size: MKV.length, body: MKV },
    { name: "voice note.opus", size: 1_572_864, body: OPUS },
    { name: "film.mkv", size: 1_610_612_736, body: MKV },
  ]);

  // small enough to show in place: its first frame loads without asking
  const clip = page.getByLabel("clip.mkv", { exact: true });
  await expect.poll(() => clip.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(32);

  // sizes read in the largest whole unit
  await expect(page.getByText("1.5 MB", { exact: true })).toBeVisible();
  await expect(page.getByText("1.5 GB", { exact: true })).toBeVisible();

  // audio, and a video too large to fetch just for being seen, play once asked
  await page.getByRole("button", { name: "Play voice note.opus" }).click();
  const note = page.getByLabel("voice note.opus", { exact: true });
  await expect.poll(() => note.evaluate((audio: HTMLAudioElement) => audio.readyState)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Play film.mkv" }).click();
  const film = page.getByLabel("film.mkv", { exact: true });
  await expect.poll(() => film.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(32);
});

test("a video the browser cannot play is offered as a download instead", async ({ page }) => {
  await showAttachments(page, [
    { name: "corrupt.mkv", size: 11, body: "not a video" },
    { name: "huge.mkv", size: 2_400_000_000, body: "not a video" },
  ]);

  // the in-place preview gives way to the file, with its size and a download
  await expect(page.getByText("This can't be played here", { exact: false })).toHaveCount(1);
  await expect(page.getByLabel("corrupt.mkv", { exact: true })).toHaveCount(0);
  await expect(page.getByText("11 B", { exact: true })).toBeVisible();

  // and so does one that only failed once Play had fetched it
  await expect(page.getByText("2.2 GB", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Play huge.mkv" }).click();
  await expect(page.getByText("This can't be played here", { exact: false })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Play huge.mkv" })).toHaveCount(0);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download huge.mkv" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("huge.mkv");
});

test("players keep their size while loading and show each file's name, size and download", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await showAttachments(page, [
    { name: "clip.mkv", size: MKV.length, body: MKV, held },
    { name: "voice note.opus", size: 1_572_864, body: OPUS },
    { name: "film.mkv", size: 1_610_612_736, body: MKV },
    { name: "notes.txt", size: 6, body: "secret" },
  ]);

  // the last attachment sits below every player, so it moves if any of them changes size
  const last = page.getByRole("button", { name: "Download notes.txt" });
  const position = async () => (await last.boundingBox())!.y;
  const start = await position();

  // a preview still on its way holds the frame it will play in
  release();
  const clip = page.getByLabel("clip.mkv", { exact: true });
  await expect.poll(() => clip.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(32);
  expect(await position()).toBe(start);

  // audio has its own controls, ready once Play has fetched the file
  const seek = page.getByRole("slider", { name: "Seek voice note.opus" });
  await expect(seek).toBeDisabled();
  await page.getByRole("button", { name: "Play voice note.opus" }).click();
  await expect(seek).toBeEnabled();
  expect(await position()).toBe(start);

  await page.getByRole("button", { name: "Play film.mkv" }).click();
  const film = page.getByLabel("film.mkv", { exact: true });
  await expect.poll(() => film.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(32);
  expect(await position()).toBe(start);

  for (const [name, size] of [
    ["clip.mkv", `${MKV.length} B`],
    ["voice note.opus", "1.5 MB"],
    ["film.mkv", "1.5 GB"],
    ["notes.txt", "6 B"],
  ]) {
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await expect(page.getByText(size, { exact: true })).toBeVisible();
  }
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download clip.mkv" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("clip.mkv");
});

test("a player starts at the volume last set on any player, and each keeps its own", async ({ page }) => {
  await showAttachments(page, [
    { name: "clip.mkv", size: MKV.length, body: MKV },
    { name: "voice note.opus", size: 1_572_864, body: OPUS },
  ]);
  const clip = page.getByLabel("clip.mkv", { exact: true });
  const note = page.getByLabel("voice note.opus", { exact: true });
  const volume = (media: typeof clip) => media.evaluate((element: HTMLMediaElement) => element.volume);
  await expect.poll(() => clip.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(32);

  await page.getByRole("button", { name: "Play voice note.opus" }).click();
  await page.getByRole("slider", { name: "voice note.opus volume" }).fill("30");
  expect(await volume(note)).toBeCloseTo(0.3);

  // the video was on screen before the level changed, and picks it up as it plays
  await page.getByRole("button", { name: "Play clip.mkv" }).click();
  await expect.poll(() => volume(clip)).toBeCloseTo(0.3);

  // turning one player up leaves the other where it was
  await page.getByRole("slider", { name: "clip.mkv volume" }).fill("80");
  expect(await volume(clip)).toBeCloseTo(0.8);
  expect(await volume(note)).toBeCloseTo(0.3);

  // muting is the player's own, and turning one all the way down is not remembered
  await page.getByRole("slider", { name: "clip.mkv volume" }).fill("0");
  await page.reload();
  await expect.poll(() => volume(note)).toBeCloseTo(0.8);
  expect(await note.evaluate((audio: HTMLAudioElement) => audio.muted)).toBe(false);
});

test("attachments use authenticated requests, download files on demand and release previews", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/api/v1/media/message_attachment/**", async (route) => {
    expect(route.request().headers().authorization).toBe("Bearer test-media-session");
    expect(route.request().url()).not.toContain("token");
    requests.push(route.request().url());
    const isImage = route.request().url().endsWith("media:dev.refract.chat:8778:73868a7a-9818-4b29-a731-118054bd5249");
    await route.fulfill({
      status: 200,
      contentType: isImage ? "image/png" : "application/octet-stream",
      body: isImage
        ? Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0b8AAAAASUVORK5CYII=",
            "base64",
          )
        : "secret",
    });
  });
  await page.goto("/tests/regression/media.html");
  const preview = page.getByRole("img", { name: "image.png" });
  await expect(preview).toHaveAttribute("src", /^blob:/);
  expect(requests).toHaveLength(1);
  expect(new URL(requests[0]).pathname).toBe(
    "/api/v1/media/message_attachment/media:dev.refract.chat:8778:73868a7a-9818-4b29-a731-118054bd5249",
  );
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download notes.txt" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("notes.txt");
  expect(requests).toHaveLength(2);
  expect(new URL(requests[1]).pathname).toBe(
    "/api/v1/media/message_attachment/media:dev.refract.chat:73868a7a-9818-4b29-a731-118054bd5248",
  );
  const previewUrl = await preview.getAttribute("src");
  await page.getByRole("button", { name: "Remove attachments" }).click();
  await expect
    .poll(() => page.evaluate((url) => (window as any).mediaProbe.revoked.includes(url), previewUrl))
    .toBe(true);
});

test("an image opens on click and its menu offers Copy image, Open image and Download in order", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const requests: string[] = [];
  await page.route("**/api/v1/media/message_attachment/**", async (route) => {
    requests.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0b8AAAAASUVORK5CYII=",
        "base64",
      ),
    });
  });
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.goto("/tests/regression/media.html");

  await page.getByRole("button", { name: "Open image.png" }).click();
  const viewer = page.getByRole("dialog", { name: "image.png" });
  await expect(viewer.getByRole("img", { name: "image.png" })).toBeVisible();
  expect(downloads).toBe(0);

  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await page.getByRole("button", { name: "Open image.png" }).click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(["Copy image", "Open image", "Download"]);
  await page.getByRole("menuitem", { name: "Open image", exact: true }).click();
  await expect(viewer.getByRole("img", { name: "image.png" })).toBeVisible();

  await page.evaluate(() => navigator.clipboard.writeText("before viewer copy"));
  await viewer.getByRole("img", { name: "image.png" }).click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(["Copy image"]);
  await page.getByRole("menuitem", { name: "Copy image", exact: true }).click();
  await expect
    .poll(() => page.evaluate(async () => (await navigator.clipboard.read()).flatMap((item) => item.types)))
    .toContain("image/png");
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);

  await page.getByRole("button", { name: "Open image.png" }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Copy image" })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: "Download" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("image.png");

  await page.evaluate(() => navigator.clipboard.writeText("before attachment copy"));
  await page.getByRole("button", { name: "Open image.png" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy image" }).click();
  await expect
    .poll(() => page.evaluate(async () => (await navigator.clipboard.read()).flatMap((item) => item.types)))
    .toContain("image/png");

  // the bar under the image downloads it too
  const [barDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download image.png" }).click(),
  ]);
  expect(barDownload.suggestedFilename()).toBe("image.png");
});

test("the opened image zooms with the wheel, a double click and the keyboard; clicking beside it closes it", async ({
  page,
}) => {
  await page.route("**/api/v1/media/message_attachment/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0b8AAAAASUVORK5CYII=",
        "base64",
      ),
    });
  });
  await page.goto("/tests/regression/media.html");

  await page.getByRole("button", { name: "Open image.png" }).click();
  const viewer = page.getByRole("dialog", { name: "image.png" });
  const image = viewer.getByRole("img", { name: "image.png" });
  await expect(image).toBeVisible();
  // the zoom is the scale of the element the image sits in
  const zoom = () => image.evaluate((img) => new DOMMatrix(getComputedStyle(img.parentElement!).transform).a);
  expect(await zoom()).toBe(1);

  // turning the wheel away zooms in about the pointer, and back out stops at fitted
  const box = (await image.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -300);
  await expect.poll(zoom).toBeGreaterThan(1);
  await page.mouse.wheel(0, 1000);
  await expect.poll(zoom).toBe(1);

  // a double click zooms in on the spot, and another backs out
  await image.dblclick();
  await expect.poll(zoom).toBeCloseTo(2.5);
  await image.dblclick();
  await expect.poll(zoom).toBe(1);
  await expect(viewer).toBeVisible();

  // + zooms in and 0 returns to fitted
  await page.keyboard.press("+");
  await expect.poll(zoom).toBeGreaterThan(1);
  await page.keyboard.press("0");
  await expect.poll(zoom).toBe(1);

  // the empty space around the image closes it
  const { width, height } = page.viewportSize()!;
  await page.mouse.click(width / 2, height - 60);
  await expect(viewer).toHaveCount(0);
});

for (const surface of ["context menu", "image viewer", "image viewer context menu"]) {
  test(`copying from the ${surface} starts the clipboard write before loading or converting the image`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      let releaseImageLoad!: () => void;
      const imageReady = new Promise<void>((resolve) => (releaseImageLoad = resolve));
      const probe = {
        imageLoads: 0,
        writes: [] as { imageLoadsAtWrite: number; type?: string; size?: number }[],
        releaseImageLoad,
      };
      (window as any).clipboardProbe = probe;
      const originalFetch = window.fetch;
      window.fetch = async (...args) => {
        if (String(args[0]).startsWith("blob:")) {
          probe.imageLoads++;
          await imageReady;
        }
        return originalFetch(...args);
      };
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          write: async (items: ClipboardItem[]) => {
            const write = { imageLoadsAtWrite: probe.imageLoads } as (typeof probe.writes)[number];
            probe.writes.push(write);
            const png = await items[0].getType("image/png");
            write.type = png.type;
            write.size = png.size;
          },
        },
      });
    });
    await page.route("**/api/v1/media/message_attachment/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0b8AAAAASUVORK5CYII=",
          "base64",
        ),
      }),
    );
    await page.goto("/tests/regression/media.html");
    await page
      .getByRole("button", { name: "Open image.png" })
      .click({ button: surface === "context menu" ? "right" : "left" });
    if (surface === "image viewer context menu") {
      await page.getByRole("dialog").getByRole("img", { name: "image.png" }).click({ button: "right" });
    }
    await page
      .getByRole(surface === "image viewer" ? "button" : "menuitem", { name: "Copy image", exact: true })
      .click();
    // Keep conversion blocked while proving that the clipboard write has
    // already started; elapsed wall time must not determine this ordering.
    await expect.poll(() => page.evaluate(() => (window as any).clipboardProbe.writes[0]?.imageLoadsAtWrite)).toBe(0);
    await expect.poll(() => page.evaluate(() => (window as any).clipboardProbe.imageLoads)).toBe(1);
    expect(await page.evaluate(() => (window as any).clipboardProbe.writes[0].type)).toBeUndefined();
    await page.evaluate(() => (window as any).clipboardProbe.releaseImageLoad());
    await expect.poll(() => page.evaluate(() => (window as any).clipboardProbe.writes[0]?.type)).toBe("image/png");
    const write = await page.evaluate(() => (window as any).clipboardProbe.writes[0]);
    expect(write.imageLoadsAtWrite).toBe(0);
    expect(write.size).toBeGreaterThan(0);
  });
}

test("an attachment access refusal produces a useful error and no direct link", async ({ page }) => {
  await page.route("**/api/v1/media/message_attachment/**", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ success: false, error: { code: "not_found" } }),
    }),
  );
  await page.goto("/tests/regression/media.html");
  await expect(page.getByRole("alert")).toContainText("You may no longer have access");
  await expect(page.locator('a[href*="/media/"]')).toHaveCount(0);
});

test("file uploads send authenticated raw bytes beyond the JSON cap and preflight oversized files", async ({
  page,
}) => {
  let uploaded = 0;
  await page.route("**/api/v1/media/message_attachment/**", (route) => route.abort());
  await page.route("**/api/v1/media/pending?**", async (route) => {
    uploaded++;
    const request = route.request();
    expect(request.headers().authorization).toBe("Bearer test-media-session");
    expect(request.headers()["content-type"]).toBe("application/octet-stream");
    const bytes = request.postDataBuffer()!;
    expect(bytes.byteLength).toBe(200 * 1024);
    expect(bytes[0]).toBe(0);
    expect(bytes[1]).toBe(255);
    const url = new URL(request.url());
    expect(url.searchParams.get("filename")).toBe("raw.txt");
    expect(url.searchParams.get("mediaType")).toBe("message_attachment");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        media: {
          id: 91,
          guid: "media:dev.refract.chat:73868a7a-9818-4b29-a731-118054bd5250",
          url: "/api/v1/media/message_attachment/media:dev.refract.chat:73868a7a-9818-4b29-a731-118054bd5250",
        },
      }),
    });
  });
  await page.goto("/tests/regression/media.html");
  const outcome = await page.evaluate(async () => {
    const bytes = new Uint8Array(200 * 1024);
    bytes[1] = 255;
    const result = await (window as any).mediaProbe.upload(new File([bytes], "raw.txt", { type: "text/plain" }));
    try {
      await (window as any).mediaProbe.upload(new File([new Uint8Array(1024 * 1024 + 1)], "large.txt"), 1024 * 1024);
      return { id: result.media.id, error: "unexpected success" };
    } catch (error: any) {
      return { id: result.media.id, error: error.message };
    }
  });
  expect(outcome.id).toBe(91);
  expect(outcome.error).toContain("exceeds the 1 MB limit per file");
  expect(uploaded).toBe(1);
});
