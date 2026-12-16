import { expect, test, type Page } from "./test";

const memberRows = (page: Page, pane?: string) =>
  (pane ? page.getByTestId(pane) : page).locator("[data-beam-member-list] [data-member-user-id]");

async function open(page: Page, query = "") {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto(`/tests/regression/index.html?channelMembers${query}`);
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await expect(page.locator("[data-channel-header]").first()).toContainText("channel-10");
  await expect(page.locator("[data-beam-member-list]").first()).toBeVisible();
}

async function expectMembers(page: Page, ids: number[], pane?: string) {
  await expect
    .poll(() =>
      memberRows(page, pane).evaluateAll((rows) =>
        rows.map((row) => Number(row.getAttribute("data-member-user-id"))).sort((a, b) => a - b),
      ),
    )
    .toEqual(ids);
}

test("server channel members come from channel access and retain offline users and live presence", async ({ page }) => {
  await open(page);
  await expectMembers(page, [1, 2]);
  expect(
    await page.evaluate(() => (window as any).regression.data.serverMembers.map((member: any) => member.id)),
  ).toEqual([1, 2, 3]);
  await expect(page.locator('[data-member-group="offline"] [data-member-user-id="2"]')).toBeVisible();
  await expect(memberRows(page).filter({ hasText: "other" })).toHaveCount(0);

  await page.evaluate(() =>
    (window as any).regression.deliver("user:status", {
      userId: 2,
      activeStatus: "online",
      statusMessage: "Available",
      statusEmoji: null,
    }),
  );
  await expect(page.locator('[data-member-group="online"] [data-member-user-id="2"]')).toContainText("Available");
  await expectMembers(page, [1, 2]);
});

test("switching channels clears the old roster and ignores a late member response", async ({ page }) => {
  await open(page);
  await expectMembers(page, [1, 2]);
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.delayNextMemberLoad(20);
    control.data.selectServer(2);
  });
  await page.waitForFunction(() => (window as any).regression.hasPendingMemberLoad(20));
  await expect(page.getByText("Loading members...", { exact: true })).toBeVisible();
  await expectMembers(page, []);

  await page.evaluate(() => (window as any).regression.data.selectChannel(21));
  await expectMembers(page, [1]);
  await page.evaluate(() => (window as any).regression.finishMemberLoad(20));
  await page.waitForFunction(() => (window as any).regression.memberCompletions.includes(20));
  // Observe React's commit after the abandoned request actually settles.
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await expectMembers(page, [1]);

  // the late answer stayed with its own channel, which is checked again on coming back
  await page.evaluate(() => (window as any).regression.data.selectChannel(20));
  await expectMembers(page, [1, 3]);
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.memberCalls.filter((id: number) => id === 20).length))
    .toBe(2);
});

test("people joining and leaving the call leave the roster alone, unless they were moved in for it", async ({
  page,
}) => {
  await open(page);
  await expectMembers(page, [1, 2]);
  const calls = () =>
    page.evaluate(() => (window as any).regression.memberCalls.filter((id: number) => id === 10).length);
  await expect.poll(() => page.evaluate(() => (window as any).regression.isMemberListRefreshing(10))).toBe(false);
  const before = await calls();

  // someone who can see the channel anyway: nothing to fetch, nothing to clear
  expect(
    await page.evaluate(() => {
      const control = (window as any).regression;
      control.deliver("channel:participant:joined", { channelId: 10, user: { id: 2 } });
      control.deliver("channel:participant:left", { channelId: 10, userId: 2 });
      control.deliver("channel:room:finished", { channelId: 10 });
      return control.isMemberListRefreshing(10);
    }),
  ).toBe(false);
  await expect(page.getByText("Loading members...", { exact: true })).toHaveCount(0);
  await expectMembers(page, [1, 2]);

  // someone moved in from outside the list appears, and goes when they leave
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(10, [1, 2, 3]);
    control.deliver("channel:participant:joined", { channelId: 10, user: { id: 3 } });
  });
  await expectMembers(page, [1, 2, 3]);
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(10, [1, 2]);
    control.deliver("channel:participant:left", { channelId: 10, userId: 3 });
  });
  await expectMembers(page, [1, 2]);
  await expect.poll(calls).toBe(before + 2);
  await expect(page.getByText("Loading members...", { exact: true })).toHaveCount(0);
});

test("permission and server membership events refresh the channel's accessible members", async ({ page }) => {
  await open(page);
  await expectMembers(page, [1, 2]);
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(10, [1, 3]);
    control.deliver("server:user:permissions:changed", { serverId: 1 });
  });
  await expectMembers(page, [1, 3]);

  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(10, [1]);
    control.deliver("server:member:left", { serverId: 1, userId: 3 });
  });
  await expectMembers(page, [1]);

  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(10, [1, 2]);
    control.deliver("server:member:joined", { serverId: 1, user: { id: 2 } });
  });
  await expectMembers(page, [1, 2]);
});

test("reopening a channel shows its last roster at once and replaces it with the server's answer", async ({ page }) => {
  await open(page);
  await expectMembers(page, [1, 2]);
  await page.evaluate(() => (window as any).regression.data.selectChannel(null));
  await page.waitForFunction(() => (window as any).regression.data.selectedChannelId === null);
  await expectMembers(page, []);
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(10, [1]);
    control.delayNextMemberLoad(10);
    control.data.selectChannel(10);
  });
  await page.waitForFunction(() => (window as any).regression.hasPendingMemberLoad(10));
  await expect(page.getByText("Loading members...", { exact: true })).toHaveCount(0);
  await expectMembers(page, [1, 2]);
  await page.evaluate(() => (window as any).regression.finishMemberLoad(10));
  await expectMembers(page, [1]);
});

test("a stale permission refresh cannot restore members removed by a newer response", async ({ page }) => {
  await open(page);
  await expectMembers(page, [1, 2]);
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(10, [1, 2, 3]);
    control.delayNextMemberLoad(10);
    control.deliver("server:user:permissions:changed", { serverId: 1 });
  });
  await page.waitForFunction(() => (window as any).regression.hasPendingMemberLoad(10));
  // the list on screen stays while it is checked
  await expect(page.getByText("Loading members...", { exact: true })).toHaveCount(0);
  await expectMembers(page, [1, 2]);

  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(10, [1]);
    control.deliver("server:user:permissions:changed", { serverId: 1 });
  });
  await expectMembers(page, [1]);
  const completedBeforeRelease = await page.evaluate(() => (window as any).regression.memberCompletions.length);
  await page.evaluate(() => (window as any).regression.finishMemberLoad(10));
  await page.waitForFunction(
    (previous) => (window as any).regression.memberCompletions.length > previous,
    completedBeforeRelease,
  );
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await expectMembers(page, [1]);
});

test("split panes load separate channel member lists and refresh only the affected server", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await open(page, "&channelMembersSplit");
  const primary = "primary-members-pane";
  const secondary = "secondary-members-pane";
  await expectMembers(page, [1, 2], primary);
  await page.getByTestId(secondary).locator("[data-channel-header] .lucide-users").click();
  await expectMembers(page, [1, 3], secondary);

  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(20, [1]);
    control.deliver("server:user:permissions:changed", { serverId: 2 });
  });
  await expectMembers(page, [1], secondary);
  await expectMembers(page, [1, 2], primary);
  expect(await page.evaluate(() => (window as any).regression.data.selectedChannelId)).toBe(10);
});

test("empty and failed channel member loads never fall back to the server roster", async ({ page }) => {
  await open(page);
  await expectMembers(page, [1, 2]);
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.setChannelMembers(20, []);
    control.data.selectServer(2);
  });
  await page.waitForFunction(() => {
    const control = (window as any).regression;
    return control.memberCompletions.includes(20) && control.isMemberListRefreshing(20) === false;
  });
  await expectMembers(page, []);

  await page.evaluate(() => {
    const control = (window as any).regression;
    control.failMemberLoads(21);
    control.data.selectChannel(21);
  });
  await page.waitForFunction(() => {
    const control = (window as any).regression;
    return control.memberCompletions.includes(21) && control.isMemberListRefreshing(21) === false;
  });
  await expectMembers(page, []);
});

test("group conversations continue to show their own participants", async ({ page }) => {
  await open(page);
  await expectMembers(page, [1, 2]);
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.data.selectServer(null);
    control.data.selectChannel(30);
  });
  await expectMembers(page, [1, 2, 3]);
});
