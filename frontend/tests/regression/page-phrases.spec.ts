import { expect, test, type Page } from "./test";

// The inbox opens with a phrase; Home and the friends home have plain titles.
type ShellPage = "home" | "inbox";
const heading = (page: Page, destination: ShellPage) => page.locator(`[data-page-heading="${destination}"] h1`);
const section = (page: Page, destination: ShellPage) =>
  page.locator(destination === "home" ? ".shell-servers-page" : ".shell-inbox-page");
const navigation = (page: Page) => page.getByRole("navigation", { name: "Main navigation", exact: true });

async function visit(page: Page, destination: ShellPage) {
  if (destination === "inbox") {
    await page.getByRole("button", { name: "Inbox", exact: true }).click();
  } else {
    await navigation(page).getByRole("button", { name: "Home", exact: true }).click();
  }
  await expect(heading(page, destination)).toBeVisible();
}

test("the inbox's phrase holds while the page is in use, and changes on each visit", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/regression/shell.html?voice&review");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  await visit(page, "inbox");
  const title = heading(page, "inbox");
  const firstPhrase = (await title.innerText()).trim();
  expect(firstPhrase.length).toBeGreaterThan(0);
  const inbox = section(page, "inbox");
  await inbox.getByRole("button", { name: "Unread", exact: true }).click();
  await expect(inbox.getByRole("button", { name: "Unread", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(title).toHaveText(firstPhrase);
  await inbox.getByRole("button", { name: "All messages", exact: true }).click();
  await expect(title).toHaveText(firstPhrase);
  await visit(page, "home");
  await visit(page, "inbox");
  await expect(title).not.toHaveText(firstPhrase);
  await expect(title).not.toBeEmpty();
  expect(errors).toEqual([]);
});

test("on a wide window a page scrolls at the window's edge while its content stays centred", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto("/tests/regression/shell.html?voice&review");
  await expect.poll(() => page.evaluate(() => (window as any).shellHarness?.ready)).toBe(true);
  for (const destination of ["home", "inbox"] as const) {
    await visit(page, destination);
    const layout = await section(page, destination).evaluate((section) => {
      const scroller = section.getBoundingClientRect();
      const content = section.querySelector("[data-page-heading]")!.getBoundingClientRect();
      return {
        scrolls: getComputedStyle(section).overflowY,
        right: scroller.right,
        window: document.documentElement.clientWidth,
        contentWidth: content.width,
        contentCentre: (content.left + content.right) / 2,
        centre: (scroller.left + scroller.right) / 2,
      };
    });
    expect(layout.scrolls, destination).toBe("auto");
    // the scroller, and so its scrollbar, reaches the window's right edge
    expect(layout.right, destination).toBe(layout.window);
    // 1440px less the gutter each side
    expect(layout.contentWidth, destination).toBeLessThanOrEqual(1440);
    expect(layout.contentWidth, destination).toBeGreaterThan(1300);
    expect(Math.abs(layout.contentCentre - layout.centre), destination).toBeLessThanOrEqual(1);
  }
});
