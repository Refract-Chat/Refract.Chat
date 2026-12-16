import { createHash } from "node:crypto";
import { expect, type Page } from "./test";
import { clockTest as test } from "./clock";

// The desktop app signs in through the system browser: the login window sends only a challenge,
// keeps the verifier to itself, and waits for the server to hand the result back.
async function openElectronLogin(page: Page) {
  await page.goto("/tests/regression/account-session.html?oauthLogin=electron");
  await expect(page.getByRole("button", { name: /google/i })).toBeEnabled();
  await page.getByRole("button", { name: /google/i }).click();
  await expect(page.getByText(/finish signing in with google/i)).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.handoffPolls)).toBe(1);
}

test("the desktop sign-in sends a challenge that matches the verifier it keeps", async ({ page }) => {
  await openElectronLogin(page);
  // Prove the poll interval, not just that at least one poll happened at an
  // arbitrary point during a busy runner's wall time.
  await page.clock.runFor(2499);
  expect(await page.evaluate(() => (window as any).accountTest.handoffPolls)).toBe(1);
  await page.clock.runFor(1);
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.handoffPolls)).toBe(2);
  const { challenges, verifiers } = await page.evaluate(() => ({
    challenges: (window as any).accountTest.handoffChallenges as string[],
    verifiers: (window as any).accountTest.handoffVerifiers as string[],
  }));
  expect(challenges).toHaveLength(1);
  expect(verifiers).toHaveLength(2);
  expect(verifiers.every((verifier) => verifier.length === 43)).toBe(true);
  expect(verifiers[1]).toBe(verifiers[0]);
  // the server only ever saw the challenge; a poll with the same verifier is what collects the result
  expect(createHash("sha256").update(verifiers[0]).digest("base64url")).toBe(challenges[0]);
});

test("the desktop sign-in signs in when the browser has finished", async ({ page }) => {
  await openElectronLogin(page);
  await page.evaluate(() => ((window as any).accountTest.handoffAnswer = "signed-in"));
  await page.clock.runFor(2500);
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.auth.isAuthenticated)).toBe(true);
  expect(await page.evaluate(() => (window as any).accountTest.oauthExchanges)).toBe(0);
  await page.clock.runFor(10_000);
  expect(await page.evaluate(() => (window as any).accountTest.handoffPolls)).toBe(2);
});

test("a refused desktop sign-in shows the reason from the server", async ({ page }) => {
  await openElectronLogin(page);
  await page.evaluate(() => ((window as any).accountTest.handoffAnswer = { error: "OAuth error: access_denied" }));
  await page.clock.runFor(2500);
  await expect(page.getByText("OAuth error: access_denied", { exact: true })).toBeVisible();
  await expect(page.getByText(/finish signing in with google/i)).toHaveCount(0);
  await page.clock.runFor(10_000);
  expect(await page.evaluate(() => (window as any).accountTest.handoffPolls)).toBe(2);
});

test("a server with no sign-in method turned on says so instead of an empty card", async ({ page }) => {
  await page.goto("/tests/regression/account-session.html?oauthLogin=electron&noSignIn");
  await expect(page.getByText(/no sign-in method turned on/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "configure server" })).toBeVisible();
  // once the admin turns one on, retrying offers it
  await page.evaluate(() => ((window as any).accountTest.authMethods = [{ name: "email", enabled: true }]));
  await page.getByRole("button", { name: "retry" }).click();
  await expect(page.getByLabel("email", { exact: true })).toBeVisible();
  await expect(page.getByText(/no sign-in method turned on/i)).toHaveCount(0);
});

test("cancelling the desktop sign-in stops waiting on the server", async ({ page }) => {
  await openElectronLogin(page);
  await page.clock.runFor(2500);
  await expect.poll(() => page.evaluate(() => (window as any).accountTest.handoffPolls)).toBe(2);
  await page.getByRole("button", { name: /cancel/i }).click();
  await expect(page.getByText(/finish signing in with google/i)).toHaveCount(0);
  const polls = await page.evaluate(() => (window as any).accountTest.handoffPolls);
  await page.clock.runFor(10_000);
  expect(await page.evaluate(() => (window as any).accountTest.handoffPolls)).toBe(polls);
});
