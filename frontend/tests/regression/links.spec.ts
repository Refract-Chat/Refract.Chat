import { expect, test } from "./test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html");
  await expect(page.getByTestId("messages")).toContainText("1000");
});

test("a url in a message is a plain link that opens in a new tab", async ({ page, context }) => {
  // the page behind the link is never fetched by the chat itself
  const fetched: string[] = [];
  await context.route("https://example.com/**", (route) => {
    fetched.push(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<title>outside</title>" });
  });

  await page.locator('[contenteditable="true"]').fill("see https://example.com/a_b.");
  const link = page.getByTestId("rendered-message").getByRole("link");
  await expect(link).toHaveText("https://example.com/a_b");
  await expect(link).toHaveAttribute("href", "https://example.com/a_b");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /noopener/);
  await expect(page.getByTestId("rendered-message").locator("img, iframe")).toHaveCount(0);
  expect(fetched).toEqual([]);

  const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await tab.waitForLoadState();
  expect(tab.url()).toBe("https://example.com/a_b");
  expect(page.url()).toContain("/tests/regression/index.html");
});

test("a link hidden in a spoiler cannot be seen or followed until revealed", async ({ page, context }) => {
  await context.route("https://example.com/**", (route) => route.fulfill({ contentType: "text/html", body: "" }));

  await page.locator('[contenteditable="true"]').fill("||https://example.com/secret||");
  const link = page.getByTestId("rendered-message").getByRole("link");
  await expect(link).toHaveCSS("color", "rgba(0, 0, 0, 0)");
  await expect(link).toHaveCSS("pointer-events", "none");

  await page.getByRole("button", { name: "https://example.com/secret" }).click();
  await expect(link).not.toHaveCSS("color", "rgba(0, 0, 0, 0)");
  expect(context.pages()).toHaveLength(1);

  const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await tab.waitForLoadState();
  expect(tab.url()).toBe("https://example.com/secret");
});

test("html in a message stays text, and only its url links", async ({ page }) => {
  await page
    .locator('[contenteditable="true"]')
    .fill('<a href="javascript:alert(1)">x</a> <a href="https://example.com">y</a>');
  const rendered = page.getByTestId("rendered-message");
  await expect(rendered).toContainText('<a href="javascript:alert(1)">x</a>');
  await expect(rendered.getByRole("link")).toHaveCount(1);
  await expect(rendered.getByRole("link")).toHaveAttribute("href", "https://example.com/");
});
