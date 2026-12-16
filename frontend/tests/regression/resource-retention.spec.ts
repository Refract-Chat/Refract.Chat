import { expect, test, type Locator, type Page } from "./test";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0b8AAAAASUVORK5CYII=",
  "base64",
);
// The same tiny VP8/Matroska fixture used by private-media.spec.ts.
const MKV = Buffer.from(
  "GkXfo6NChoEBQveBAULygQRC84EIQoKIbWF0cm9za2FCh4EEQoWBAhhTgGcBAAAAAAAB8xFNm3TAv4TmS0tSTbuLU6uEFUmpZlOsgaFNu4tTq4QWVK5rU6yBzE27jFOrhBJUw2dTrIIBLk27jFOrhBxTu2tTrIIB1+wBAAAAAAAAUwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFUmpZqa/hEm2L/Iq17GDD0JATYCETGF2ZldBhExhdmZEiYhAWQAAAAAAABZUrmvdv4RBLcGirgEAAAAAAABO14EBc8WIAAAAAAAAAAGcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QF9eEA4JCwgSC6gRiagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ9a/hCJF4nlzc81jwItjxYgAAAAAAAAAAWfImEWjh0VOQ09ERVJEh4tMYXZjIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDAuMTAwMDAwMDAwAB9DtnXJv4Qwl+Jd54EAo76BAACA0AIAnQEqIAAYAABHCIWFiIWEiAICAnWqA/gCCCEc8tD++/Bv/9hn/YZ/2Gf/2Gf/9/qvf1Xv6r/aEBxTu2uXv4RCUsGou4+zgQC3iveBAfGCAYnwgQk=",
  "base64",
);

const revoked = (page: Page, url: string | null) =>
  page.evaluate((value) => (window as any).mediaProbe.revoked.includes(value), url);

async function letVisibilitySettle(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

async function moveOffscreen(row: Locator, offscreen: boolean) {
  await row.evaluate(
    (element, hidden) =>
      new Promise<void>((resolve) => {
        const observer = new IntersectionObserver(
          ([entry]) => {
            if (entry.isIntersecting === !hidden) {
              observer.disconnect();
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            }
          },
          { rootMargin: "100px" },
        );
        element.style.transform = hidden ? "translateY(2000px)" : "";
        observer.observe(element);
      }),
    offscreen,
  );
}

test("viewed image previews release their blob outside the viewport without collapsing history, and reload on return", async ({
  page,
}) => {
  let requests = 0;
  await page.route("**/api/v1/media/message_attachment/**", (route) => {
    requests++;
    return route.fulfill({ contentType: "image/png", body: PNG });
  });
  await page.goto("/tests/regression/media.html");
  const row = page.locator('[data-media-attachment="image.png"]');
  const image = row.getByRole("img", { name: "image.png" });
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0))
    .toBe(true);
  const originalUrl = await image.getAttribute("src");
  const originalHeight = (await row.boundingBox())!.height;
  await page.evaluate(() => {
    document.getElementById("root")!.style.paddingBottom = "2400px";
    window.scrollTo(0, 1800);
  });
  await expect.poll(() => revoked(page, originalUrl)).toBe(true);
  await expect(image).toHaveCount(0);
  expect((await row.boundingBox())!.height).toBeCloseTo(originalHeight, 1);
  expect(requests).toBe(1);

  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(image).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0))
    .toBe(true);
  expect(await image.getAttribute("src")).not.toBe(originalUrl);
  expect(requests).toBe(2);
  expect((await row.boundingBox())!.height).toBeCloseTo(originalHeight, 1);
});

test("releasing wrapped image previews keeps adjacent cards in their columns near the wrap breakpoint", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1103, height: 712 });
  const requests: string[] = [];
  await page.addInitScript(() => {
    (window as any).mediaAttachmentGrid = { width: 700, height: 300 };
    (window as any).mediaAttachments = ["first.png", "second.png", "third.png"].map((filename, index) => ({
      url: `/api/v1/media/message_attachment/media:dev.refract.chat:73868a7a-9818-4b29-a731-11805400100${index}`,
      filename,
      extension: "png",
      size: 1000,
      createdAt: null,
    }));
  });
  await page.route("**/api/v1/media/message_attachment/**", (route) => {
    requests.push(route.request().url());
    return route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="800"><rect width="1000" height="800" fill="blue"/></svg>',
    });
  });
  await page.goto("/tests/regression/media.html");
  const scroller = page.locator("[data-message-scroll]");
  const first = page.locator('[data-media-attachment="first.png"] > div');
  const third = page.locator('[data-media-attachment="third.png"] > div');
  const firstImage = page.getByRole("img", { name: "first.png", exact: true });
  await expect
    .poll(() =>
      page
        .getByRole("img")
        .evaluateAll((images) => images.filter((image) => (image as HTMLImageElement).naturalWidth > 0).length),
    )
    .toBe(3);
  const originalSource = await firstImage.getAttribute("src");
  const thirdImage = page.getByRole("img", { name: "third.png", exact: true });
  const thirdSource = await thirdImage.getAttribute("src");
  const firstWidth = (await first.boundingBox())!.width;
  const thirdX = (await third.boundingBox())!.x;
  expect(firstWidth).toBe(320);
  await scroller.evaluate((element) => {
    element.scrollTop = 450;
  });
  await expect.poll(() => revoked(page, originalSource)).toBe(true);
  await expect(firstImage).toHaveCount(0);
  expect((await first.boundingBox())!.width).toBeCloseTo(firstWidth, 1);

  // The visible third card must not jump into the space of released previews,
  // trigger scroll anchoring, and pull those previews back into view repeatedly.
  for (const width of [700, 652, 668, 700]) {
    await scroller.evaluate((element, value) => {
      element.style.width = `${value}px`;
    }, width);
    await letVisibilitySettle(page);
    const positions = await third.evaluate(
      (element) =>
        new Promise<{ x: number; y: number }[]>((resolve) => {
          const positions: { x: number; y: number }[] = [];
          const sample = () => {
            const bounds = element.getBoundingClientRect();
            positions.push({ x: bounds.x, y: bounds.y });
            if (positions.length < 20) requestAnimationFrame(sample);
            else resolve(positions);
          };
          requestAnimationFrame(sample);
        }),
    );
    expect(positions.every((position) => Math.abs(position.x - thirdX) < 1)).toBe(true);
    expect(
      Math.max(...positions.map((position) => position.y)) - Math.min(...positions.map((position) => position.y)),
    ).toBeLessThan(1);
  }
  await expect(thirdImage).toHaveAttribute("src", thirdSource!);
  expect(await revoked(page, thirdSource)).toBe(false);
  expect(requests.length).toBeLessThanOrEqual(5);
});

test("an automatic attachment request aborts if its row leaves the viewport before the download finishes", async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const failed: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.url().includes("/media/message_attachment/")) failed.push(request.failure()?.errorText ?? "failed");
  });
  await page.route("**/api/v1/media/message_attachment/**", async (route) => {
    await held;
    await route.fulfill({ contentType: "image/png", body: PNG }).catch(() => {});
  });
  const requested = page.waitForRequest("**/api/v1/media/message_attachment/**");
  await page.goto("/tests/regression/media.html");
  await requested;
  await moveOffscreen(page.locator('[data-media-attachment="image.png"]'), true);
  await expect.poll(() => failed.length).toBe(1);
  release();
  await expect(page.getByRole("img", { name: "image.png" })).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("an open image viewer keeps its source when the underlying attachment is offscreen", async ({ page }) => {
  await page.route("**/api/v1/media/message_attachment/**", (route) =>
    route.fulfill({ contentType: "image/png", body: PNG }),
  );
  await page.goto("/tests/regression/media.html");
  const row = page.locator('[data-media-attachment="image.png"]');
  await row.getByRole("button", { name: "Open image.png" }).click();
  const viewer = page.getByRole("dialog", { name: "image.png" });
  const source = await viewer.getByRole("img").getAttribute("src");
  await moveOffscreen(row, true);
  await expect(viewer.getByRole("img")).toBeVisible();
  expect(await revoked(page, source)).toBe(false);
  await moveOffscreen(row, false);
  await viewer.getByRole("button", { name: "Close", exact: true }).click();
  await moveOffscreen(row, true);
  await expect.poll(() => revoked(page, source)).toBe(true);
});

test("playing video previews stay alive offscreen and release their source once paused", async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).mediaAttachments = [
      {
        url: "/api/v1/media/message_attachment/media:dev.refract.chat:73868a7a-9818-4b29-a731-118054001000",
        filename: "clip.mkv",
        extension: "mkv",
        size: 1000,
        createdAt: null,
      },
    ];
  });
  await page.route("**/api/v1/media/message_attachment/**", (route) =>
    route.fulfill({ contentType: "application/octet-stream", body: MKV }),
  );
  await page.goto("/tests/regression/media.html");
  const row = page.locator('[data-media-attachment="clip.mkv"]');
  const video = row.getByLabel("clip.mkv", { exact: true });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.videoWidth)).toBe(32);
  const source = await video.getAttribute("src");
  await video.evaluate((element: HTMLVideoElement) => {
    element.loop = true;
    element.muted = true;
  });
  await row.getByRole("button", { name: "Play clip.mkv", exact: true }).click();
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
  await moveOffscreen(row, true);
  await expect(video).toHaveAttribute("src", source!);
  expect(await revoked(page, source)).toBe(false);
  await video.evaluate((element: HTMLVideoElement) => element.pause());
  await expect.poll(() => revoked(page, source)).toBe(true);
  await expect(video).toHaveCount(0);
});

test("closing the member sidebar unmounts its member rows while preserving the sidebar frame", async ({ page }) => {
  await page.goto("/tests/regression/shell.html?voice&review&userDrag");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name: "Sound & Signal", exact: true })
    .click();
  await page.getByRole("complementary", { name: "Channels", exact: true }).locator('[data-channel-id="10"]').click();
  const members = page.locator("[data-member-user-id]");
  await expect(members.first()).toBeVisible();
  const count = await members.count();
  const toggle = page
    .getByRole("region", { name: "Main conversation", exact: true })
    .locator("[data-channel-header] svg.lucide-users")
    .last();
  await toggle.click();
  await expect(members).toHaveCount(0);
  await expect(page.locator("[data-beam-member-list]")).toHaveCount(1);
  await toggle.click();
  await expect(members).toHaveCount(count);
  await expect(members.first()).toBeVisible();
  await letVisibilitySettle(page);
});
