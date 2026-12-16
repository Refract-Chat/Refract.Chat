import { expect, type Page } from "./test";
import { clockTest as test } from "./clock";

async function open(page: Page) {
  await page.goto("/tests/regression/async-hooks.html");
  await page.waitForFunction(() => (window as any).asyncHooks?.snapshot);
}
const snapshot = (page: Page) => page.evaluate(() => (window as any).asyncHooks.snapshot());
async function search(page: Page, query: string, scope = "channel:1") {
  await page.evaluate(({ query, scope }) => (window as any).asyncHooks.setSearch(query, scope), { query, scope });
  await page.clock.runFor(350);
}

test("switching search channels clears the previous channel's selectable results", async ({ page }) => {
  await open(page);
  await search(page, "hello");
  await page.evaluate(() => (window as any).asyncHooks.searches[0].answer([11, 12], 2));
  await expect.poll(async () => (await snapshot(page)).items).toEqual([11, 12]);
  await search(page, "hello", "channel:2");
  expect((await snapshot(page)).items).toEqual([]);
  await page.evaluate(() => (window as any).asyncHooks.searches[1].answer([21], 1));
  await expect.poll(async () => (await snapshot(page)).items).toEqual([21]);
});

test("overlapping message pages advance by fetched rows and stop after an empty page", async ({ page }) => {
  await open(page);
  await search(page, "hello");
  await page.evaluate(() => (window as any).asyncHooks.searches[0].answer([1, 2], 6));
  await expect.poll(async () => (await snapshot(page)).state).toBe("ready");
  await page.evaluate(() => (window as any).asyncHooks.more());
  await page.evaluate(() => (window as any).asyncHooks.searches[1].answer([2, 3], 6));
  await expect.poll(async () => (await snapshot(page)).items).toEqual([1, 2, 3]);
  await page.evaluate(() => (window as any).asyncHooks.more());
  expect(await page.evaluate(() => (window as any).asyncHooks.searches[2].offset)).toBe(4);
  await page.evaluate(() => (window as any).asyncHooks.searches[2].answer([], 6));
  await expect.poll(async () => (await snapshot(page)).hasMore).toBe(false);
});

test("a disabled or empty search cannot be restarted through retry", async ({ page }) => {
  await open(page);
  await search(page, "hello");
  await page.evaluate(() => (window as any).asyncHooks.setSearch("", null));
  await page.evaluate(() => (window as any).asyncHooks.retry());
  expect(await page.evaluate(() => (window as any).asyncHooks.searches.length)).toBe(1);
  expect((await snapshot(page)).state).toBe("idle");
});

for (const outcome of ["success", "failure"] as const) {
  test(`a late search ${outcome} cannot replace the next channel's results`, async ({ page }) => {
    await open(page);
    await search(page, "hello");
    await expect.poll(() => page.evaluate(() => (window as any).asyncHooks.searches.length)).toBe(1);
    await search(page, "hello", "channel:2");
    await expect.poll(() => page.evaluate(() => (window as any).asyncHooks.searches.length)).toBe(2);
    expect(await page.evaluate(() => (window as any).asyncHooks.searches[0].signal.aborted)).toBe(true);
    await page.evaluate(() => (window as any).asyncHooks.searches[1].answer([21], 1));
    await expect.poll(async () => (await snapshot(page)).items).toEqual([21]);
    await page.evaluate((outcome) => {
      const oldRequest = (window as any).asyncHooks.searches[0];
      return outcome === "success" ? oldRequest.answer([11], 1) : oldRequest.reject(new Error("Old channel offline"));
    }, outcome);
    expect((await snapshot(page)).items).toEqual([21]);
    expect((await snapshot(page)).state).toBe("ready");
  });
}

test("a delayed soundboard response cannot replace the newly selected server", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).asyncHooks.setServer(1));
  await page.evaluate(() => (window as any).asyncHooks.setServer(2));
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[1].answer(["server two"]));
  await expect.poll(async () => (await snapshot(page)).sounds).toEqual(["server two"]);
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[0].answer(["server one"]));
  expect((await snapshot(page)).sounds).toEqual(["server two"]);
});

test("a delayed soundboard failure cannot replace the newly selected server's success", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).asyncHooks.setServer(1));
  await page.evaluate(() => (window as any).asyncHooks.setServer(2));
  await expect.poll(() => page.evaluate(() => (window as any).asyncHooks.soundRequests.length)).toBe(2);
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[1].answer(["server two"]));
  await expect.poll(async () => (await snapshot(page)).sounds).toEqual(["server two"]);
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[0].reject(new Error("Old server offline")));
  expect((await snapshot(page)).sounds).toEqual(["server two"]);
  expect((await snapshot(page)).soundError).toBeNull();
});

test("a socket soundboard update takes priority over an older fetch", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).asyncHooks.setServer(1));
  await page.evaluate(() => (window as any).asyncHooks.soundUpdate(1, ["new sound"]));
  await expect.poll(async () => (await snapshot(page)).sounds).toEqual(["new sound"]);
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[0].answer(["deleted sound"]));
  expect((await snapshot(page)).sounds).toEqual(["new sound"]);
});

test("soundboard errors clear on another server and retry", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).asyncHooks.setServer(1));
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[0].reject(new Error("Offline")));
  await expect.poll(async () => (await snapshot(page)).soundError).toBeTruthy();
  await page.evaluate(() => (window as any).asyncHooks.setServer(2));
  expect((await snapshot(page)).soundError).toBeNull();
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[1].reject(new Error("Offline")));
  await expect.poll(async () => (await snapshot(page)).soundError).toBeTruthy();
  await page.evaluate(() => (window as any).asyncHooks.reloadSounds());
  expect((await snapshot(page)).soundError).toBeNull();
  await expect.poll(() => page.evaluate(() => (window as any).asyncHooks.soundRequests.length)).toBe(3);
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[2].answer(["retried sound"]));
  await expect.poll(async () => (await snapshot(page)).sounds).toEqual(["retried sound"]);
});

test("soundboard cache does not carry one account's sounds into another account", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).asyncHooks.setServer(1));
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[0].answer(["account one"]));
  await expect.poll(async () => (await snapshot(page)).sounds).toEqual(["account one"]);
  await page.evaluate(() => (window as any).asyncHooks.setServer(null));
  await page.evaluate(() => (window as any).asyncHooks.changeUser(2));
  await page.evaluate(() => (window as any).asyncHooks.setServer(1));
  expect((await snapshot(page)).sounds).toBeNull();
  await expect.poll(() => page.evaluate(() => (window as any).asyncHooks.soundRequests.length)).toBe(2);
  await page.evaluate(() => (window as any).asyncHooks.soundRequests[1].answer(["account two"]));
  await expect.poll(async () => (await snapshot(page)).sounds).toEqual(["account two"]);
});
