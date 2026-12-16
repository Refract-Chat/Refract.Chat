import { expect, test, type Page } from "./test";
import { clockTest, observeTimeouts } from "./clock";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * Profiles people have styled themselves: what they show, and that their CSS
 * stays inside them. The peer's profile comes from the harness's stubbed
 * `api.user.getProfile`; `?profile=hostile` gives it CSS that tries to escape.
 */
async function openCard(page: Page, variant: "styled" | "hostile") {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/index.html?profile=${variant}`);
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.getByRole("button", { name: "Peer profile", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Message @peer" })).toBeVisible();
}

const card = (page: Page) => page.locator('.profile[data-surface="card"]');

test("the card shows the profile's name, tagline, bio, shape and badges", async ({ page }) => {
  await openCard(page, "styled");
  await expect(card(page).locator(".profile-display-name")).toHaveText("Peer Person");
  await expect(card(page).locator(".profile-username")).toHaveText("peer");
  await expect(card(page).locator(".profile-pronouns")).toHaveText("I like turtles");
  await expect(card(page).locator(".profile-bio-text")).toHaveText("here is a story all about how...");
  await expect(card(page)).toHaveAttribute("data-shape", "hexagon");
  await expect(card(page).locator('.profile-badge[data-badge-scope="instance"]')).toHaveCount(1);
  await expect(card(page).getByRole("button", { name: /1 mutual server/ })).toBeVisible();

  // the tooltip is drawn outside the profile, so it tells the truth about the badge
  await card(page).getByRole("img", { name: "Egg hunter" }).hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText("Found the hidden egg");
  await expect(tooltip).toContainText("Instance badge");
});

test("opening the card starts in its message box, with no tooltip open", async ({ page }) => {
  await openCard(page, "styled");
  await expect(page.getByRole("textbox", { name: "Message @peer" })).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

test("the card's mutual servers and friends each open the full profile at their own list", async ({ page }) => {
  await openCard(page, "styled");
  await card(page).getByRole("button", { name: "1 mutual friend", exact: true }).click();
  const full = page.locator('.profile[data-surface="full"]');
  await expect(full.getByRole("tab", { name: /Mutual friends/ })).toHaveAttribute("aria-selected", "true");
  await expect(full.locator(".profile-mutual-friends")).toContainText("other");

  await page.keyboard.press("Escape");
  await expect(full).toHaveCount(0);
  await page.getByRole("button", { name: "Peer profile", exact: true }).click();
  await card(page).getByRole("button", { name: "1 mutual server", exact: true }).click();
  await expect(
    page.locator('.profile[data-surface="full"]').getByRole("tab", { name: /Mutual servers/ }),
  ).toHaveAttribute("aria-selected", "true");
});

test("a profile's CSS styles its own profile and nothing else", async ({ page }) => {
  await openCard(page, "styled");
  await expect(card(page).locator(".profile-display-name")).toHaveCSS("color", "rgb(1, 2, 3)");
  await expect(page.getByTestId("profile-decoy")).not.toHaveCSS("color", "rgb(1, 2, 3)");

  // keyframes are renamed into the profile's scope, so they cannot redefine the app's
  await expect(card(page).locator(".profile-avatar")).toHaveCSS("animation-name", "pf-u2-pulse");
});

test("profile animations stop for viewers who ask for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCard(page, "styled");
  await expect(card(page).locator(".profile-avatar")).toHaveCSS("animation-name", "none");
  // the rest of the CSS still applies
  await expect(card(page).locator(".profile-display-name")).toHaveCSS("color", "rgb(1, 2, 3)");
});

clockTest(
  "profile GIFs freeze in lists, resume for speech, and respect the saved animation preference",
  async ({ page }) => {
    await page.goto("/tests/regression/index.html?cssPreferences");
    await expect(page.getByTestId("ready")).toHaveText("true");
    const speakingHoldMs = 1500;
    const speechTimers = await observeTimeouts(page, speakingHoldMs);
    // Three coloured frames, so the frame a paused avatar holds can be read back from its canvas.
    const gif =
      "data:image/gif;base64,R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAGQAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQBGQABACwAAAAAAgACAIEAgAAAAAAAAAAAAAAIBgABCAQQEAAh+QQBGQABACwAAAAAAgACAIEAAP8AAAAAAAAAAAAIBgABCAQQEAA7";
    await page.evaluate((url) => (window as any).cssPreferences.setMedia({ url, extension: "gif" }), gif);
    // Playing, the browser animates an <img>; paused, a canvas holds a frame and the <img> is gone.
    const peer = page.getByTestId("peer-avatar");
    const avatar = peer.locator("canvas");
    const pixel = (canvas: typeof avatar) =>
      canvas.evaluate((element: HTMLCanvasElement) => [...element.getContext("2d")!.getImageData(0, 0, 1, 1).data]);
    const expectPlaying = async (where: typeof peer) => {
      await expect(where.locator("img")).toBeVisible();
      await expect(where.locator("canvas")).toBeHidden();
    };
    const expectPaused = async (where: typeof peer) => {
      await expect(where.locator("canvas")).toBeVisible();
      await expect(where.locator("img")).toHaveCount(0);
    };
    await expect.poll(() => pixel(avatar)).toEqual([255, 0, 0, 255]);
    await expectPaused(peer);
    const card = page.getByTestId("server-one-card").locator(".profile-avatar");
    await expectPlaying(card);
    // Viewing a profile does not start every copy of that user's avatar in lists.
    await expectPaused(peer);
    expect(await pixel(avatar)).toEqual([255, 0, 0, 255]);
    await page.evaluate(() => (window as any).cssPreferences.setSpeaking(true));
    await expectPlaying(peer);
    // The 1500 ms hold is two complete GIF loops. Start 300 ms into speech so
    // pausing must retain the green second frame, rather than its red first one.
    await page.clock.runFor(300);
    const before = await speechTimers.evaluate((scheduled) => scheduled.length);
    await page.evaluate(() => (window as any).cssPreferences.setSpeaking(false));
    await expect.poll(() => speechTimers.evaluate((scheduled) => scheduled.length)).toBeGreaterThan(before);
    // It keeps playing across a gap between words, then holds the frame it reached.
    await page.clock.runFor(speakingHoldMs - 1);
    await expect(peer.locator("img")).toBeVisible();
    await page.clock.runFor(1);
    await expectPaused(peer);
    const paused = await pixel(avatar);
    expect(paused).toEqual([0, 128, 0, 255]);
    // The viewed card keeps playing while this avatar remains on its paused frame.
    await expectPlaying(card);
    await page.clock.runFor(500);
    expect(await pixel(avatar)).toEqual(paused);
    await page.evaluate(() => (window as any).cssPreferences.setSpeaking(true));
    await expectPlaying(peer);

    await page.getByRole("button", { name: "CSS settings" }).click();
    await page.getByRole("switch", { name: "Animate other people's profiles" }).click();
    await expectPaused(card);
    // their own picture still plays for them
    await expectPlaying(page.getByTestId("own-profile").locator(".profile-avatar"));
    await page.clock.runFor(800);
    await expect
      .poll(() => page.evaluate(() => (window as any).cssPreferences.saves.at(-1)?.animateOtherProfiles))
      .toBe(false);
    await page.reload();
    await expect(page.getByTestId("ready")).toHaveText("true");
    await expect
      .poll(() => page.evaluate(() => (window as any).cssPreferences.preferences.animateOtherProfiles))
      .toBe(false);
  },
);

// Three coloured frames with a transparent border expose any fallback painted
// beneath the image, even when decoding itself preserves the GIF's alpha.
const transparentGif =
  "R0lGODlhBAAEAIEAAAAAAP8AAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQJGQAAACwAAAAABAAEAAAIDQABCBQYIABBgwMBBAQAIfkECRkAAAAsAQABAAIAAgCBAAAAAP8AAAAAAAAACAYAAwgMEBAAIfkECRkAAAAsAQABAAIAAgCBAAAAAAD/AAAAAAAACAYAAwgMEBAAOw==";

for (const browserFallback of [false, true]) {
  test(`transparent GIF avatars expose the background while idle, speaking and paused (${browserFallback ? "browser fallback" : "decoded"})`, async ({
    page,
  }) => {
    if (browserFallback) {
      await page.addInitScript(() => {
        Object.defineProperty(window, "ImageDecoder", { value: undefined, configurable: true });
      });
    }
    await page.goto("/tests/regression/index.html?cssPreferences");
    await expect(page.getByTestId("ready")).toHaveText("true");
    await page.evaluate(
      (url) => (window as any).cssPreferences.setMedia({ url, extension: "gif" }),
      `data:image/gif;base64,${transparentGif}`,
    );
    const avatar = page.getByTestId("peer-avatar");
    const canvas = avatar.locator("canvas");
    const pixels = () =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const context = element.getContext("2d")!;
        return {
          corner: [...context.getImageData(0, 0, 1, 1).data],
          center: [...context.getImageData(1, 1, 1, 1).data],
        };
      });
    await expect.poll(pixels).toEqual({ corner: [0, 0, 0, 0], center: [255, 0, 0, 255] });
    await expect(avatar.locator('[data-slot="avatar-fallback"]')).toHaveCount(0);

    // the browser plays it either way; ImageDecoder only matters for the frame it pauses on
    await page.evaluate(() => (window as any).cssPreferences.setSpeaking(true));
    await expect(avatar.locator("img")).toBeVisible();
    await expect(avatar.locator("img")).toHaveJSProperty("naturalWidth", 4);
    await expect(canvas).toBeHidden();
    await expect(avatar.locator('[data-slot="avatar-fallback"]')).toHaveCount(0);

    await page.evaluate(() => (window as any).cssPreferences.setSpeaking(false));
    // after the hold across gaps between words
    await expect(canvas).toBeVisible();
    await expect(avatar.locator("img")).toHaveCount(0);
    expect((await pixels()).corner).toEqual([0, 0, 0, 0]);
    await expect(avatar.locator('[data-slot="avatar-fallback"]')).toHaveCount(0);
  });
}

for (const extension of ["gif", "svg"] as const) {
  test(`transparent ${extension.toUpperCase()} avatars never flash initials while loading, changing or remounting`, async ({
    page,
  }) => {
    const contentType = extension === "gif" ? "image/gif" : "image/svg+xml";
    const body =
      extension === "gif"
        ? Buffer.from(transparentGif, "base64")
        : '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect x="1" y="1" width="2" height="2" fill="red"/></svg>';
    const pictures = new Map<
      string,
      { requested: Promise<void>; markRequested: () => void; pending: Promise<void>; release: () => void }
    >();
    const holdPicture = (name: string) => {
      let markRequested!: () => void;
      let release!: () => void;
      const requested = new Promise<void>((resolve) => {
        markRequested = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const picture = { requested, markRequested, pending, release };
      pictures.set(name, picture);
      return picture;
    };
    await page.route(`**/transparent-avatar.${extension}?*`, async (route) => {
      const picture = pictures.get(new URL(route.request().url()).search.slice(1))!;
      picture.markRequested();
      await picture.pending;
      await route.fulfill({ contentType, body });
    });
    await page.route(`**/broken-avatar.${extension}`, (route) => route.fulfill({ contentType, body: "invalid image" }));

    try {
      await page.goto("/tests/regression/index.html?cssPreferences");
      await expect(page.getByTestId("ready")).toHaveText("true");
      const avatar = page.getByTestId("peer-avatar");
      const fallback = avatar.locator('[data-slot="avatar-fallback"]');
      // Observe insertion, rather than just the eventual state: a fallback
      // removed as soon as the first frame loads can still flash for one paint.
      await avatar.evaluate((element) => {
        const insertions: string[] = [];
        const observer = new MutationObserver((mutations) => {
          for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
              if (!(node instanceof Element)) continue;
              if (
                node.matches('[data-slot="avatar-fallback"]') ||
                node.querySelector('[data-slot="avatar-fallback"]')
              ) {
                insertions.push(node.textContent ?? "");
              }
            }
          }
        });
        observer.observe(element, { childList: true, subtree: true });
        (window as any).avatarLoading = { insertions, observer };
      });
      const setPicture = async (path: string | null, pictureExtension: string = extension) => {
        await page.evaluate(
          (media) => (window as any).cssPreferences.setMedia(media),
          path ? { url: new URL(path, page.url()).href, extension: pictureExtension } : undefined,
        );
      };
      const expectNoFlash = async () => {
        await expect(fallback).toHaveCount(0);
        expect(await page.evaluate(() => (window as any).avatarLoading.insertions)).toEqual([]);
      };
      const loaded = async () => {
        if (extension === "gif") await expect(avatar.locator("canvas")).toHaveJSProperty("width", 4);
        else await expect(avatar.locator('[data-slot="avatar-image"]')).toHaveJSProperty("naturalWidth", 4);
        await expectNoFlash();
      };
      const remount = async () => {
        const generation = Number(await avatar.getAttribute("data-avatar-generation"));
        await page.evaluate(() => (window as any).cssPreferences.remountAvatar());
        await expect(avatar).toHaveAttribute("data-avatar-generation", String(generation + 1));
      };

      const initial = holdPicture("initial");
      await setPicture(`/transparent-avatar.${extension}?initial`);
      await initial.requested;
      await expectNoFlash();
      // New message and voice-join surfaces mount another copy of a known URL,
      // both before its response arrives and after it has already been decoded.
      await remount();
      await expectNoFlash();
      initial.release();
      await loaded();
      await remount();
      await loaded();

      // Switching from Radix's static image to custom animated media must not
      // carry over either the old image status or its default backing.
      await setPicture(
        "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='4'%3E%3Crect x='1' y='1' width='2' height='2' fill='red'/%3E%3C/svg%3E",
        "svg",
      );
      await expect(avatar.locator('[data-slot="avatar-image"]')).toHaveJSProperty("naturalWidth", 4);
      await expectNoFlash();
      for (const name of ["after-static", "replacement"]) {
        const picture = holdPicture(name);
        await setPicture(`/transparent-avatar.${extension}?${name}`);
        await picture.requested;
        await expectNoFlash();
        picture.release();
        await loaded();
      }

      // Initials remain useful for a missing picture or a confirmed failure.
      await page.evaluate(() => (window as any).avatarLoading.observer.disconnect());
      const brokenResponse = page.waitForResponse(`**/broken-avatar.${extension}`);
      await setPicture(`/broken-avatar.${extension}`);
      await brokenResponse;
      await expect(fallback).toBeVisible();
      await setPicture(null);
      await expect(fallback).toBeVisible();
    } finally {
      pictures.forEach((picture) => picture.release());
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}

test("failed WebM avatars show initials and remove the failed video surface", async ({ page }) => {
  let release!: () => void;
  let markRequested!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requested = new Promise<void>((resolve) => {
    markRequested = resolve;
  });
  await page.route("**/broken-avatar.webm", async (route) => {
    markRequested();
    await pending;
    await route.fulfill({ contentType: "video/webm", body: "invalid video" });
  });
  try {
    await page.goto("/tests/regression/index.html?cssPreferences");
    await expect(page.getByTestId("ready")).toHaveText("true");
    await page.evaluate(
      (url) => (window as any).cssPreferences.setMedia({ url, extension: "webm" }),
      new URL("/broken-avatar.webm", page.url()).href,
    );
    await requested;
    const avatar = page.getByTestId("peer-avatar");
    const fallback = avatar.locator('[data-slot="avatar-fallback"]');
    await expect(avatar.locator("video")).toHaveCount(1);
    await expect(fallback).toHaveCount(0);
    release();
    await expect(fallback).toBeVisible();
    // An opaque failed video can cover the initials even when they are mounted.
    await expect(avatar.locator("video")).toHaveCount(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});

for (const extension of ["gif", "webp", "webm"]) {
  test(`${extension.toUpperCase()} avatars with missing or blank URLs show initials`, async ({ page }) => {
    await page.goto("/tests/regression/index.html?cssPreferences");
    await expect(page.getByTestId("ready")).toHaveText("true");
    const avatar = page.getByTestId("peer-avatar");
    for (const media of [{ extension }, { extension, url: "   " }]) {
      const generation = Number(await avatar.getAttribute("data-avatar-generation"));
      await page.evaluate((picture) => {
        (window as any).cssPreferences.setMedia(picture);
        (window as any).cssPreferences.remountAvatar();
      }, media);
      await expect(avatar).toHaveAttribute("data-avatar-generation", String(generation + 1));
      await expect(avatar.locator('[data-slot="avatar-fallback"]')).toBeVisible();
      await expect(avatar.locator("img, canvas, video")).toHaveCount(0);
    }
  });
}

test("a GIF avatar the browser already has never shows the placeholder when it mounts again", async ({ page }) => {
  await page.route("**/cached-avatar.gif", (route) =>
    route.fulfill({
      contentType: "image/gif",
      headers: { "cache-control": "max-age=3600" },
      body: Buffer.from(transparentGif, "base64"),
    }),
  );
  await page.goto("/tests/regression/index.html?cssPreferences");
  await expect(page.getByTestId("ready")).toHaveText("true");
  const setPicture = (url: string, extension: string) =>
    page.evaluate((media) => (window as any).cssPreferences.setMedia(media), { url, extension });
  const avatar = page.getByTestId("peer-avatar");
  const gif = new URL("/cached-avatar.gif", page.url()).href;
  await setPicture(gif, "gif");
  await expect(avatar.locator("canvas")).toHaveJSProperty("width", 4);
  await setPicture(
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='4'%3E%3Crect width='4' height='4' fill='red'/%3E%3C/svg%3E",
    "svg",
  );
  await expect(avatar.locator('[data-slot="avatar-image"]')).toBeVisible();

  // Record insertions through the whole transition, including a fallback
  // mounted and removed before an eventual-state assertion can observe it.
  await avatar.evaluate((element) => {
    const seen = ((window as any).cachedAvatarFallback = {
      inserted: false,
      observer: null as MutationObserver | null,
    });
    seen.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (
            node instanceof Element &&
            (node.matches('[data-slot="avatar-fallback"]') || node.querySelector('[data-slot="avatar-fallback"]'))
          ) {
            seen.inserted = true;
          }
        }
      }
    });
    seen.observer.observe(element, { childList: true, subtree: true });
  });
  await setPicture(gif, "gif");
  await expect(avatar.locator("canvas")).toHaveJSProperty("width", 4);

  // Joining a voice channel mounts a fresh copy of that already-loaded URL.
  const generation = Number(await avatar.getAttribute("data-avatar-generation"));
  await page.evaluate(() => (window as any).cssPreferences.remountAvatar());
  await expect(avatar).toHaveAttribute("data-avatar-generation", String(generation + 1));
  await expect(avatar.locator("canvas")).toHaveJSProperty("width", 4);
  await expect(avatar.locator('[data-slot="avatar-fallback"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).cachedAvatarFallback.inserted)).toBe(false);
  await page.evaluate(() => (window as any).cachedAvatarFallback.observer.disconnect());
});

test("profile WebM pauses and resumes the same video, and reduced motion overrides playback", async ({ page }) => {
  // Reuse valid encoded media: recording a canvas live can produce an empty
  // clip when compositor frames are throttled on a busy browser worker.
  const body = await readFile(resolve(process.cwd(), "tests/regression/fixtures/film-1280x720.webm"));
  await page.route("**/profile-avatar.webm", (route) => route.fulfill({ contentType: "video/webm", body }));
  await page.goto("/tests/regression/index.html?cssPreferences");
  await expect(page.getByTestId("ready")).toHaveText("true");
  await page.evaluate(
    (url) => (window as any).cssPreferences.setMedia({ url, extension: "webm" }),
    new URL("/profile-avatar.webm", page.url()).href,
  );
  const video = page.getByTestId("peer-avatar").locator("video");
  await expect(video).toHaveJSProperty("videoWidth", 1280);
  await expect(video).toHaveJSProperty("paused", true);
  await page.evaluate(() => (window as any).cssPreferences.setSpeaking(true));
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.15);
  await expect(page.getByTestId("peer-avatar").locator('[data-slot="avatar-fallback"]')).toHaveCount(0);
  await page.evaluate(() => (window as any).cssPreferences.setSpeaking(false));
  await expect(video).toHaveJSProperty("paused", true);
  const frames = await video.evaluate(
    (element: HTMLVideoElement) => element.getVideoPlaybackQuality().totalVideoFrames,
  );
  const node = await video.elementHandle();
  await page.evaluate(() => (window as any).cssPreferences.setSpeaking(true));
  await expect(video).toHaveJSProperty("paused", false);
  expect(await video.evaluate((element, previous) => element === previous, node)).toBe(true);
  // The short clip can loop after resuming, so its playback time need not grow.
  // The frame count keeps increasing across loops and proves playback resumed.
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.getVideoPlaybackQuality().totalVideoFrames))
    .toBeGreaterThan(frames);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(video).toHaveJSProperty("paused", true);
  await expect(page.getByTestId("private-panel").locator(".profile-avatar video")).toHaveJSProperty("paused", true);
});

test("hostile CSS stays inside the card and cannot cover its controls", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await openCard(page, "hostile");

  // the boundary itself: containment keeps position: fixed and painting inside it.
  // Checked directly, because the popover's own transform would also contain
  // fixed children and hide a regression in the rule
  const scope = page.locator('[data-profile-scope="u2"]').first();
  const containment = await scope.evaluate((element) => {
    const style = getComputedStyle(element);
    return { contain: style.contain, isolation: style.isolation };
  });
  // browsers report layout + paint + style by its shorthand, "content"
  expect(containment.contain).toMatch(/^(content|strict)$|(?=.*layout)(?=.*paint)/);
  expect(containment.isolation).toBe("isolate");

  // position: fixed is contained by the profile's scope, not the window. Both
  // measured in one go: the popover is still zooming in, so separate reads
  // would compare different frames of the animation
  const { frame, banner } = await page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().toJSON();
    return {
      frame: box('.profile-frame[data-surface="card"]'),
      banner: box('.profile[data-surface="card"] .profile-banner'),
    };
  });
  expect(banner.left).toBeGreaterThanOrEqual(frame.left - 1);
  expect(banner.top).toBeGreaterThanOrEqual(frame.top - 1);
  expect(banner.right).toBeLessThanOrEqual(frame.right + 1);
  expect(banner.bottom).toBeLessThanOrEqual(frame.bottom + 1);

  // the page outside the card is untouched and still on top where it should be
  await expect(page.getByTestId("profile-decoy")).toBeVisible();
  const outside = await page.evaluate(() => document.elementFromPoint(2, 2)?.closest(".profile") ?? null);
  expect(outside).toBeNull();
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--background")),
  ).not.toBe("rgb(255, 0, 0)");

  // nothing was fetched on the profile's behalf
  expect(requests.some((url) => url.includes("evil.test"))).toBe(false);

  // the controls sit above the profile, so the covering layer cannot swallow clicks
  await page.getByRole("button", { name: "View full profile" }).click();
  await expect(page.locator('.profile[data-surface="full"]')).toBeVisible();
});

test.describe("auto-assigned badges", () => {
  async function open(page: Page, query: string) {
    await page.route("**/api/**", (route) => route.abort());
    await page.goto(`/tests/regression/index.html?${query}`);
    // the badge manager stands in for the usual probe, which is what reports ready
    if (query !== "badges") await expect(page.getByTestId("ready")).toHaveText("true");
  }

  test("switching auto-assign on builds a rule of AND conditions and OR criteria", async ({ page }) => {
    await open(page, "badges");
    await page.getByRole("switch", { name: "Assign MSN Messenger automatically" }).click();

    // no rule yet, so the builder opens with a first condition ready
    const summary = page.getByTestId("badge-rule-summary");
    await expect(summary).toHaveText("Sent a /buzz for the first time");

    await page.getByRole("button", { name: "New criteria (OR)" }).click();
    const second = page.getByRole("group", { name: "Condition 1 of criteria 2" });
    await second.getByLabel("Field").selectOption("profile.avatar_shape");
    await second.getByLabel("Value").selectOption("hexagon");
    await page.getByRole("region", { name: "Criteria 2" }).getByRole("button", { name: "AND" }).click();
    const third = page.getByRole("group", { name: "Condition 2 of criteria 2" });
    await third.getByLabel("Field").selectOption("action.message");
    await third.getByLabel("Operator").selectOption("at_least");
    await third.getByLabel("Value").fill("0");
    await expect(summary).toContainText("whole number");
    await expect(page.getByRole("button", { name: "Save rule" })).toBeDisabled();
    await third.getByLabel("Value").fill("1000");
    await expect(summary).toHaveText(
      "(Sent a /buzz for the first time) or (Picture shape is hexagon and Sent a message at least 1,000 times)",
    );

    await page.getByRole("button", { name: "Save rule" }).click();
    const updates = await page.evaluate(() => (window as any).regression.badgeUpdates);
    expect(updates).toEqual([
      {
        badgeId: 80,
        changes: {
          autoAssign: true,
          autoRule: {
            groups: [
              { conditions: [{ field: "action.buzz", operator: "first_time" }] },
              {
                conditions: [
                  { field: "profile.avatar_shape", operator: "is", value: "hexagon" },
                  { field: "action.message", operator: "at_least", value: 1000 },
                ],
              },
            ],
          },
        },
      },
    ]);

    // back in the list, switched on and saying what earns it
    await expect(page.getByRole("switch", { name: "Assign MSN Messenger automatically" })).toBeChecked();
    await expect(page.getByText("(Sent a /buzz for the first time) or (Picture shape")).toBeVisible();

    // switching off keeps the rule
    await page.getByRole("switch", { name: "Assign MSN Messenger automatically" }).click();
    await expect(page.getByRole("switch", { name: "Assign MSN Messenger automatically" })).not.toBeChecked();
    expect((await page.evaluate(() => (window as any).regression.badgeUpdates)).at(-1).changes).toEqual({
      autoAssign: false,
    });
  });

  test("a new badge pops up like an achievement, once, and is marked seen", async ({ page }) => {
    // one given while away is waiting at startup
    await open(page, "unseenBadge");
    const popups = page.getByTestId("badge-unlocked");
    await expect(popups).toHaveCount(1);
    await expect(popups.first()).toContainText("Badge unlocked");
    await expect(popups.first()).toContainText("Cake");
    await expect(popups.first()).toContainText("A year on the instance");
    await expect.poll(() => page.evaluate(() => (window as any).regression.badgesSeen)).toEqual([70]);

    // one given live, by hand, arrives on the socket; a repeat of it is not shown twice
    await page.evaluate(() => {
      const regression = (window as any).regression;
      const badge = regression.ownBadge({ badgeId: 71, name: "Helper", auto: false, reason: "Ran the quiz" });
      regression.deliver("badge:awarded", { badge });
      regression.deliver("badge:awarded", { badge });
    });
    const helper = popups.filter({ hasText: "Helper" });
    await expect(helper).toHaveCount(1);
    await expect(helper).toContainText("You got a badge");
    await expect(helper).toContainText("Ran the quiz");
    await expect.poll(() => page.evaluate(() => (window as any).regression.badgesSeen)).toEqual([70, 71]);

    await helper.click();
    await expect(helper).toHaveCount(0);
  });
});
