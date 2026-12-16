import { expect, test, type Page } from "./test";
import { dragLayoutItem } from "./layout-drag";

async function open(page: Page, query = "") {
  await page.goto(`/tests/regression/index.html?server&categories&channelLayout${query}`);
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
}

test("local instance admins can arrange another owner's server, members can't, and a copy goes by its owner's roles", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await open(page);
  await page.evaluate(() => (window as any).regression.data.selectServer(2));
  const sidebar = page.getByRole("complementary", { name: "Channels", exact: true });
  const rows = sidebar.locator("[data-layout-channel]");
  const names = sidebar.locator(".shell-channel-name");
  const manage = sidebar.getByRole("button", { name: "Manage channels", exact: true });
  await expect(names).toHaveText(["channel-20", "channel-21"]);

  // Text rows still drag into split views; no role means they cannot change the server's layout.
  await expect(manage).toHaveCount(0);
  await rows.first().focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(names).toHaveText(["channel-20", "channel-21"]);
  expect(await page.evaluate(() => (window as any).regression.layoutCalls)).toEqual([]);

  await page.evaluate(() => (window as any).regression.setInstanceRole("ADMIN"));
  await expect(manage).toBeVisible();
  await dragLayoutItem(page, rows.first(), rows.last(), { targetPosition: { x: 30, y: 25 }, side: "after" });
  await expect(names).toHaveText(["channel-21", "channel-20"]);
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.layoutCalls))
    .toEqual([
      {
        serverId: 2,
        channels: [
          { id: 21, categoryId: null, position: 0 },
          { id: 20, categoryId: null, position: 1 },
        ],
        categories: [],
      },
    ]);
  await manage.click();
  await expect(page.getByRole("dialog").locator("[data-layout-channel]").first()).toHaveAttribute("draggable", "true");

  // A copy of another instance's server is arranged there, by whoever its roles let: being an
  // admin of this instance counts for nothing in it.
  await open(page, "&serverInstance=remote.example");
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setInstanceRole("ADMIN");
    control.data.selectServer(2);
  });
  await expect(names).toHaveText(["channel-20", "channel-21"]);
  await expect(manage).toHaveCount(0);
  await rows.first().focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(names).toHaveText(["channel-20", "channel-21"]);
  expect(await page.evaluate(() => (window as any).regression.layoutCalls)).toEqual([]);

  // Where its roles do let them (the harness's server 1 gives this user everything), they arrange
  // it from here, and the change is sent on as it is for a server of this instance.
  await page.evaluate(() => (window as any).regression.data.selectServer(1));
  await expect(names).toHaveText(["channel-10", "channel-15", "channel-14", "channel-13"]);
  await expect(manage).toBeVisible();
  await expect(sidebar.locator("[data-layout-category]").first()).toHaveAttribute("draggable", "true");
  await rows.first().focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.layoutCalls.map((call: any) => call.serverId)))
    .toEqual([1]);
});
