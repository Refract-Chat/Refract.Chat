import { expect, test, type Page } from "./test";

const image = (colour: string) => ({
  url: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="3" height="1"><rect width="3" height="1" fill="${colour}"/></svg>`)}`,
  extension: "svg",
  filename: `${colour}.svg`,
  size: 100,
  createdAt: null,
});

const surfaces = ["server-one-card", "private-panel", "private-full", "own-preview"];

async function openProfiles(page: Page) {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?cssPreferences");
  await expect(page.getByTestId("ready")).toHaveText("true");
  for (const surface of surfaces) {
    await expect(page.getByTestId(surface).locator(".profile")).toHaveAttribute("data-loaded", "true");
  }
}

test("saved and draft banners use their own picture on every profile surface", async ({ page }) => {
  await openProfiles(page);
  const icon = image("red");
  const banner = image("blue");
  const replacement = image("green");
  await page.evaluate((pictures) => (window as any).cssPreferences.setSavedPictures(pictures), { icon, banner });

  for (const surface of surfaces) {
    const profile = page.getByTestId(surface);
    await expect(profile.locator(".profile-banner")).toHaveCSS("background-image", `url("${banner.url}")`);
    await expect(profile.locator(".profile-avatar-image")).toHaveAttribute("src", icon.url);
  }

  await page.evaluate((banner) => (window as any).cssPreferences.setProfileDraft({ banner }), replacement);
  for (const surface of surfaces) {
    const profile = page.getByTestId(surface);
    await expect(profile.locator(".profile-banner")).toHaveCSS("background-image", `url("${replacement.url}")`);
    await expect(profile.locator(".profile-avatar-image")).toHaveAttribute("src", icon.url);
  }

  // Removing the draft restores the saved banner, without touching the avatar.
  await page.evaluate(() => (window as any).cssPreferences.setProfileDraft(undefined));
  for (const surface of surfaces) {
    await expect(page.getByTestId(surface).locator(".profile-banner")).toHaveCSS(
      "background-image",
      `url("${banner.url}")`,
    );
  }
});

test("choosing profile colours paints the banner even over a panel background", async ({ page }) => {
  await openProfiles(page);
  await page.evaluate(
    (pictures) => {
      const controls = (window as any).cssPreferences;
      controls.setSavedPictures({ icon: pictures.icon, banner: pictures.banner });
      controls.setProfileDraft({ banner: null, background: pictures.background });
    },
    { icon: image("red"), banner: image("blue"), background: image("green") },
  );

  for (const surface of surfaces) {
    const profile = page.getByTestId(surface);
    await expect(profile.locator(".profile")).not.toHaveAttribute("data-has-banner", "");
    await expect(profile.locator(".profile-banner")).toHaveCSS(
      "background-image",
      "linear-gradient(120deg, rgb(170, 51, 0), rgb(68, 0, 119))",
    );
  }

  // One colour still produces a valid image value, and clearing both returns
  // the ordinary default instead of revealing the panel's picture.
  await page.evaluate(() =>
    (window as any).cssPreferences.setProfileDraft({ banner: null, primaryColor: null, accentColor: "#123456" }),
  );
  await expect(page.getByTestId("private-full").locator(".profile-banner")).toHaveCSS(
    "background-image",
    "linear-gradient(120deg, rgb(18, 52, 86), rgb(18, 52, 86))",
  );
  await page.evaluate(() =>
    (window as any).cssPreferences.setProfileDraft({ banner: null, primaryColor: null, accentColor: null }),
  );
  await expect(page.getByTestId("private-full").locator(".profile-banner")).toHaveCSS(
    "background-image",
    "linear-gradient(120deg, rgb(30, 58, 138), rgb(49, 46, 129))",
  );
});

test("a layered custom banner follows the chosen picture and colour fallback without losing its effects", async ({
  page,
}) => {
  await openProfiles(page);
  const icon = image("red");
  const banner = image("blue");
  const replacement = image("green");
  // This profile's original last layer used --profile-avatar-image, so its
  // banner controls could never change that layer. Keep its effects and use
  // the banner's own variable, including the selected colours as a fallback.
  const customCss = `.profile-banner {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    border-radius: 23px 23px 0 0;
    background-image:
      linear-gradient(0deg, #0c0718 0%, #160b2866 28%, #0c071800 75%),
      repeating-linear-gradient(112deg, transparent 0 16%, #79ffeb21 19%, #a960ff66 23%, #ff6dd530 27%, transparent 34%),
      linear-gradient(100deg, #5b278f66, #001f3026 50%, #ffb66112),
      var(--profile-banner-image, var(--profile-banner-fallback));
    background-size: 100% 100%, 240% 180%, 100% 100%, cover;
    background-position: center, 0% 30%, center, 60% 38%;
    box-shadow: inset 0 1px 0 #fff0cc44, inset 0 -1px 0 #bb83ff77;
  }`;
  await page.evaluate(
    ({ icon, banner, customCss }) => {
      const controls = (window as any).cssPreferences;
      controls.setSavedPictures({ icon, banner });
      controls.setProfileDraft({ customCss });
    },
    { icon, banner, customCss },
  );

  const savedLayer = `url("${banner.url}")`;
  const first = page.getByTestId(surfaces[0]).locator(".profile-banner");
  await expect.poll(() => first.evaluate((element) => getComputedStyle(element).backgroundImage)).toContain(savedLayer);
  const background = await first.evaluate((element) => getComputedStyle(element).backgroundImage);
  expect(background.endsWith(savedLayer)).toBe(true);
  const effects = background.slice(0, -savedLayer.length);
  expect(effects.match(/linear-gradient\(/g)).toHaveLength(3);
  for (const surface of surfaces) {
    const displayedBanner = page.getByTestId(surface).locator(".profile-banner");
    await expect(displayedBanner).toHaveCSS("background-image", effects + savedLayer);
    await expect(displayedBanner).toHaveCSS("background-size", "100% 100%, 240% 180%, 100% 100%, cover");
  }

  await page.evaluate(
    ({ banner, customCss }) => (window as any).cssPreferences.setProfileDraft({ banner, customCss }),
    { banner: replacement, customCss },
  );
  for (const surface of surfaces) {
    await expect(page.getByTestId(surface).locator(".profile-banner")).toHaveCSS(
      "background-image",
      effects + `url("${replacement.url}")`,
    );
  }

  for (const colours of [
    {
      primaryColor: "#aa3300",
      accentColor: "#440077",
      fallback: "linear-gradient(120deg, rgb(170, 51, 0), rgb(68, 0, 119))",
    },
    { primaryColor: null, accentColor: null, fallback: "linear-gradient(120deg, rgb(30, 58, 138), rgb(49, 46, 129))" },
  ]) {
    await page.evaluate(
      ({ customCss, primaryColor, accentColor }) =>
        (window as any).cssPreferences.setProfileDraft({ banner: null, customCss, primaryColor, accentColor }),
      { customCss, primaryColor: colours.primaryColor, accentColor: colours.accentColor },
    );
    for (const surface of surfaces) {
      await expect(page.getByTestId(surface).locator(".profile-banner")).toHaveCSS(
        "background-image",
        effects + colours.fallback,
      );
    }
  }
});
