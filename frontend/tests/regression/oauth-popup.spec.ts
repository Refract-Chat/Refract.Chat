import { expect, test, type Page } from "./test";

async function open(page: Page) {
  await page.goto("/tests/regression/account-session.html?oauthLogin");
  await expect(page.getByRole("button", { name: /google/i })).toBeEnabled();
  const popupReady = page.waitForEvent("popup");
  await page.getByRole("button", { name: /google/i }).click();
  const popup = await popupReady;
  await popup.waitForLoadState();
  return popup;
}

test("OAuth ignores messages from another window and accepts the actual popup", async ({ page }) => {
  const popup = await open(page);
  await page.evaluate(() => window.postMessage({ type: "oauth_error", data: { message: "Forged failure" } }, "*"));
  await expect(page.getByText("Forged failure", { exact: true })).toHaveCount(0);
  await popup.evaluate(() =>
    window.opener.postMessage({ type: "oauth_error", data: { message: "Trusted failure" } }, "*"),
  );
  await expect(page.getByText("Trusted failure", { exact: true })).toBeVisible();
});

test("OAuth ignores a message claiming the popup from a different origin", async ({ page }) => {
  const popup = await open(page);
  await page.evaluate(() =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: (window as any).accountTest.popup,
        origin: "https://unrelated.example",
        data: { type: "oauth_error", data: { message: "Wrong origin" } },
      }),
    ),
  );
  await expect(page.getByText("Wrong origin", { exact: true })).toHaveCount(0);
  await popup.evaluate(() =>
    window.opener.postMessage({ type: "oauth_error", data: { message: "Actual popup" } }, "*"),
  );
  await expect(page.getByText("Actual popup", { exact: true })).toBeVisible();
});

test("closing the login view detaches the OAuth listener", async ({ page }) => {
  const popup = await open(page);
  await page.evaluate(() => (window as any).accountTest.showLogin(false));
  await expect(page.getByRole("button", { name: /google/i })).toHaveCount(0);
  await page.evaluate(() => {
    localStorage.setItem("oauth_provider", "google");
    localStorage.setItem("oauth_code", "test-code");
    localStorage.setItem("oauth_state", "test-state");
  });
  await popup.evaluate(() => window.opener.postMessage({ type: "oauth_success" }, "*"));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => (window as any).accountTest.oauthExchanges)).toBe(0);
});

test("a valid OAuth popup completion exchanges the credentials exactly once", async ({ page }) => {
  const popup = await open(page);
  await page.evaluate(() => {
    localStorage.setItem("oauth_provider", "google");
    localStorage.setItem("oauth_code", "test-code");
    localStorage.setItem("oauth_state", "test-state");
  });
  await popup.evaluate(() => window.opener.postMessage({ type: "oauth_success" }, "*"));
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.oauthExchanges)).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.auth.isAuthenticated)).toBe(true);
});
