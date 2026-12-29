import { expect, test, type Locator, type Page } from "./test";
import { clockTest } from "./clock";

const address = "alice@remote.example:9443";
const inviteCode = "Ab3dE5gH7j";
const remoteInvite = `https://REMOTE.example:9443/invite/${inviteCode}`;
const searchInput = (page: Page) => page.getByPlaceholder("Username, ID or username@instance");
const searchResult = (page: Page, name = address) =>
  page.getByRole("button").filter({ has: page.getByText(name, { exact: true }) });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Join a server" });
const searches = (page: Page) => page.evaluate(() => (window as any).regression.federation.searches);
const joins = (page: Page) => page.evaluate(() => (window as any).regression.federation.joins);

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/tests/regression/index.html?federation");
  await page.waitForFunction(
    () => (window as any).regression?.data && !(window as any).regression.data.isLoadingInitialData,
  );
  await expect.poll(() => page.evaluate(() => (window as any).regression.data.federationEnabled)).toBe(true);
});

async function openFriends(page: Page) {
  await page.getByRole("button", { name: "Add friend", exact: true }).click();
  await expect(searchInput(page)).toBeVisible();
}

async function openInvite(page: Page, link = remoteInvite) {
  await page.getByRole("button", { name: "Join by invite" }).click();
  await dialog(page).getByRole("textbox", { name: "Invite link", exact: true }).fill(link);
}

clockTest("remote friend lookup waits for a complete address and debounces edits", async ({ page }) => {
  await openFriends(page);
  for (const partial of ["alice@", "alice@remote", "alice@@remote.example", "al ice@remote.example"]) {
    await searchInput(page).fill(partial);
    await page.clock.fastForward(300);
    expect(await searches(page)).toEqual([]);
  }
  await searchInput(page).fill("alice@old.example");
  await page.clock.fastForward(100);
  await searchInput(page).fill(`  @${address}  `);
  await page.clock.fastForward(249);
  expect(await searches(page)).toEqual([]);
  await page.clock.fastForward(1);
  await expect(searchResult(page)).toBeVisible();
  expect(await searches(page)).toEqual([address]);
});

for (const method of ["selection", "manual"] as const) {
  test(`remote friend ${method} sends the resolved local user id and refreshes pending requests`, async ({ page }) => {
    await openFriends(page);
    await searchInput(page).fill(method === "manual" ? "  @ALICE@REMOTE.example:9443  " : address);
    const result = searchResult(page);
    await expect(result).toBeVisible();
    if (method === "selection") await result.click();
    else await page.getByRole("button", { name: "Send friend request", exact: true }).click();
    await expect(page.getByText("Friend request sent!", { exact: true })).toBeVisible();
    await expect(searchInput(page)).toHaveValue("");
    await expect.poll(() => page.evaluate(() => (window as any).regression.federation.friendRequests)).toEqual([42]);
    await page.getByRole("button", { name: /^Sent requests/ }).click();
    const sent = page.getByRole("listitem", { name: `Friend request to ${address}`, exact: true });
    await expect(sent).toBeVisible();
    await expect(sent).toContainText("Request sent");
  });
}

for (const outcome of ["resolve", "reject"] as const) {
  test(`a stale remote search ${outcome} cannot replace a newer local result`, async ({ page }) => {
    await openFriends(page);
    await page.evaluate(() => ((window as any).regression.federation.delaySearch = true));
    await searchInput(page).fill(address);
    await expect.poll(() => page.evaluate(() => (window as any).regression.federation.pendingSearches.length)).toBe(1);
    await page.evaluate(() => {
      const control = (window as any).regression.federation;
      control.delaySearch = false;
      control.searchResults = [{ id: 43, username: "local-alice" }];
    });
    await searchInput(page).fill("local-alice");
    await expect(searchResult(page, "local-alice")).toBeVisible();
    await page.evaluate((action) => (window as any).regression.federation.pendingSearches[0][action](), outcome);
    await expect(searchResult(page, "local-alice")).toBeVisible();
    await expect(searchResult(page)).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await searches(page)).toEqual([address, "local-alice"]);
  });
}

test("clearing or hiding remote search discards in-flight results", async ({ page }) => {
  await openFriends(page);
  await page.evaluate(() => ((window as any).regression.federation.delaySearch = true));
  await searchInput(page).fill(address);
  await expect.poll(() => page.evaluate(() => (window as any).regression.federation.pendingSearches.length)).toBe(1);
  await searchInput(page).fill("");
  await page.evaluate(() => (window as any).regression.federation.pendingSearches[0].resolve());
  await expect(searchResult(page)).toHaveCount(0);
  await searchInput(page).fill(address);
  await expect.poll(() => page.evaluate(() => (window as any).regression.federation.pendingSearches.length)).toBe(2);
  await page.getByRole("button", { name: "Add friend", exact: true }).click();
  await page.evaluate(() => (window as any).regression.federation.pendingSearches[1].reject());
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.federation.friendRequests)).toEqual([]);
});

test("remote lookup and friend request errors are shown without reporting success and recover on retry", async ({
  page,
}) => {
  await openFriends(page);
  await page.evaluate(() => {
    (window as any).regression.federation.searchError = {
      code: "federation_instance_unreachable",
      message: "Remote directory unavailable.",
    };
  });
  await searchInput(page).fill(address);
  await expect(page.getByRole("alert")).toHaveText("Remote directory unavailable.");
  await page.evaluate(() => {
    const control = (window as any).regression.federation;
    control.searchError = null;
    control.friendError = {
      code: "federation_instance_unreachable",
      message: "Remote instance cannot receive requests.",
    };
  });
  await searchInput(page).fill(`@ALICE@remote.example:9443`);
  await expect(searchResult(page)).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  const send = page.getByRole("button", { name: "Send friend request", exact: true });
  await send.click();
  await expect(page.getByText("Remote instance cannot receive requests.", { exact: true })).toBeVisible();
  await expect(page.getByText("Friend request sent!", { exact: true })).toHaveCount(0);
  await expect(send).toBeEnabled();
  expect(await page.evaluate(() => (window as any).regression.federation.outgoing)).toEqual([]);
  await page.evaluate(() => ((window as any).regression.federation.friendError = null));
  await send.click();
  await expect(page.getByText("Friend request sent!", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).regression.federation.friendRequests)).toEqual([42, 42]);
});

test("an empty remote lookup never sends a friend request to a different user", async ({ page }) => {
  await openFriends(page);
  await page.evaluate(() => ((window as any).regression.federation.searchResults = []));
  await searchInput(page).fill(address);
  await expect.poll(() => searches(page)).toEqual([address]);
  await page.getByRole("button", { name: "Send friend request", exact: true }).click();
  await expect(page.getByText("User not found", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).regression.federation.friendRequests)).toEqual([]);
});

test("federation settings refresh the friend search guidance without remounting", async ({ page }) => {
  await openFriends(page);
  await expect(page.getByText(/if they're on another instance/)).toBeVisible();
  await page.evaluate(() => {
    const control = (window as any).regression;
    control.federation.enabled = false;
    control.deliver("instance:settings:changed", {});
  });
  await expect(page.getByPlaceholder("Search by user ID or username")).toBeVisible();
  await expect(page.getByText(/if they're on another instance/)).toHaveCount(0);
});

for (const [link, instance] of [
  [remoteInvite, "remote.example:9443"],
  [`http://localhost:8878/invite/${inviteCode}`, "localhost:8878"],
  [`http://127.0.0.1:3107/invite/${inviteCode}`, null],
  [`/invite/${inviteCode}`, null],
  [inviteCode, null],
] as const) {
  test(`invite preview and join preserve the destination for ${link}`, async ({ page }) => {
    await openInvite(page, link);
    await expect(
      dialog(page).getByRole("heading", { name: instance ? `Lounge at ${instance}` : "Local lounge" }),
    ).toBeVisible();
    expect(await page.evaluate(() => (window as any).regression.federation.previews)).toEqual([[inviteCode, instance]]);
    await dialog(page).getByRole("button", { name: "Join server", exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await joins(page)).toEqual([[inviteCode, instance]]);
    await expect.poll(() => page.evaluate(() => (window as any).regression.data.selectedServerId)).toBe(72);
  });
}

test("remote joining prevents duplicate submission and waits for the new server list before selecting", async ({
  page,
}) => {
  await page.evaluate(() => {
    const control = (window as any).regression.federation;
    control.delayJoin = true;
    control.delayRefresh = true;
  });
  await openInvite(page);
  await expect(dialog(page).getByText(`${address} invited you to join`, { exact: true })).toBeVisible();
  await expect(dialog(page).getByText(/3 members/)).toBeVisible();
  expect(
    await page.evaluate(() => (window as any).regression.data.servers.some((server: any) => server.id === 72)),
  ).toBe(false);
  const join = dialog(page).getByRole("button", { name: "Join server", exact: true });
  await join.click();
  await expect(join).toBeDisabled();
  await expect.poll(() => joins(page)).toEqual([[inviteCode, "remote.example:9443"]]);
  await page.evaluate(() => (window as any).regression.federation.releaseJoin());
  await expect
    .poll(() => page.evaluate(() => (window as any).regression.federation.events))
    .toEqual(["joined", "refresh-start"]);
  await expect(join).toBeDisabled();
  expect(await page.evaluate(() => (window as any).regression.data.selectedServerId)).not.toBe(72);
  await page.evaluate(() => (window as any).regression.federation.releaseRefresh());
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).regression.data.currentServer?.id)).toBe(72);
  await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveText(
    "Welcome to Lounge at remote.example:9443",
  );
  expect(await joins(page)).toEqual([[inviteCode, "remote.example:9443"]]);
});

for (const outcome of ["resolve", "reject"] as const) {
  test(`a stale invite preview ${outcome} cannot replace the same code on a different instance`, async ({ page }) => {
    await page.evaluate(() => ((window as any).regression.federation.delayPreview = true));
    await openInvite(page);
    await expect(dialog(page).getByText("Opening the invite…", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).regression.federation.pendingPreviews.length)).toBe(1);
    await page.evaluate(() => ((window as any).regression.federation.delayPreview = false));
    await dialog(page)
      .getByRole("textbox", { name: "Invite link", exact: true })
      .fill(`https://second.example/invite/${inviteCode}`);
    await expect(dialog(page).getByRole("heading", { name: "Lounge at second.example" })).toBeVisible();
    await page.evaluate((action) => (window as any).regression.federation.pendingPreviews[0][action](), outcome);
    await expect(dialog(page).getByRole("heading", { name: "Lounge at second.example" })).toBeVisible();
    await expect(dialog(page).getByText(/revoked|Stale invite missing/)).toHaveCount(0);
    await dialog(page).getByRole("button", { name: "Join server", exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await joins(page)).toEqual([[inviteCode, "second.example"]]);
  });
}

// each error once, between the preview and the join
for (const [stage, code, message, expected] of [
  ["preview", "invite_link_not_found", "Missing invite", "That invite link doesn't exist, or has been revoked."],
  [
    "join",
    "invite_link_expired",
    "This remote invite has reached its use limit.",
    "This remote invite has reached its use limit.",
  ],
  ["preview", "user_banned", "Banned", "A server moderator must lift the ban before you can join."],
  [
    "join",
    "federation_instance_unreachable",
    "The remote instance is unavailable. Try again later.",
    "The remote instance is unavailable. Try again later.",
  ],
] as const) {
  test(`remote invite ${stage} reports ${code} without selecting a server`, async ({ page }) => {
    await page.evaluate(
      ({ stage, code, message }) => {
        (window as any).regression.federation[`${stage}Error`] = { code, message };
      },
      { stage, code, message },
    );
    await openInvite(page);
    if (stage === "join") await dialog(page).getByRole("button", { name: "Join server", exact: true }).click();
    await expect(dialog(page)).toContainText(expected);
    // a join that failed can be tried again; an invite that can't be read has nothing to join
    await expect(dialog(page).getByRole("button", { name: "Join server", exact: true })).toHaveCount(
      stage === "join" ? 1 : 0,
    );
    await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).regression.data.selectedServerId)).not.toBe(72);
    expect(await joins(page)).toEqual(stage === "join" ? [[inviteCode, "remote.example:9443"]] : []);
    // reopening the same invite clears the failed preview or join state
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await page.evaluate(() => {
      const control = (window as any).regression.federation;
      control.previewError = null;
      control.joinError = null;
    });
    await page.getByRole("button", { name: "Join by invite" }).click();
    await expect(dialog(page).getByRole("textbox", { name: "Invite link", exact: true })).toHaveValue("");
    await dialog(page).getByRole("textbox", { name: "Invite link", exact: true }).fill(remoteInvite);
    await dialog(page).getByRole("button", { name: "Join server", exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window as any).regression.data.selectedServerId)).toBe(72);
  });
}

test("an existing remote membership opens the server without a new-member toast", async ({ page }) => {
  await page.evaluate(() => ((window as any).regression.federation.isMember = true));
  await openInvite(page);
  await expect(dialog(page).getByRole("button", { name: "Join server", exact: true })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Open server", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).regression.data.selectedServerId)).toBe(72);
  expect(await joins(page)).toEqual([[inviteCode, "remote.example:9443"]]);
  await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveCount(0);
});

test("a message for an instance that can't be reached waits in its row until it is sent, given up on or discarded", async ({
  page,
}) => {
  await page.goto("/tests/regression/index.html?composer");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  const input = page.locator('[contenteditable="true"]');
  const rowOf = (text: string) => page.locator("[data-message-id]").filter({ hasText: text });
  const send = async (text: string) => {
    await input.fill(text);
    await input.press("Enter");
    await expect(rowOf(text)).toHaveCount(1);
  };
  /** what our instance holds, the latest last */
  const held = (): Promise<any[]> => page.evaluate(() => (window as any).regression.heldSends.items);
  /** what the server tells the writer's devices of a held message */
  const told = (update: Record<string, unknown>) =>
    page.evaluate((payload) => (window as any).regression.deliver("federation:queued:updated", payload), update);

  // our instance holds it: the row stays, waiting, and says so at the right rather than "Sending..."
  await page.evaluate(() => ((window as any).regression.heldSends.enabled = true));
  await send("written while it is away");
  const waiting = rowOf("written while it is away");
  await expect(waiting.locator("[data-federation-delivery=sending]")).toBeVisible();
  await expect(waiting).not.toContainText("Sending...");
  await expect(input).toHaveText("");
  await waiting.locator("[data-federation-delivery]").hover();
  await expect(page.getByRole("tooltip")).toContainText("Waiting for remote.example");
  await page.mouse.move(0, 0);

  // reading the channel again keeps it, once: it comes with the latest page
  await page.evaluate(async () => {
    await (window as any).regression.data.selectChannel(10, { refreshHistory: true });
  });
  await expect(waiting).toHaveCount(1);
  await expect(waiting.locator("[data-federation-delivery=sending]")).toBeVisible();

  // sent: the row becomes the message, and nothing waits any more
  const first = (await held()).at(-1);
  await page.evaluate(() => ((window as any).regression.heldSends.items = []));
  await told({
    guid: first.guid,
    nonce: first.nonce,
    channelId: 10,
    state: "sent",
    message: {
      id: 9300,
      guid: first.guid,
      channelId: 10,
      createdBy: 1,
      content: first.content,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      author: { id: 1, username: "owner" },
    },
  });
  await expect(page.locator('[data-message-id="9300"]')).toContainText("written while it is away");
  await expect(waiting).toHaveCount(1);
  await expect(page.locator('[data-message-id="9300"] [data-federation-delivery=sending]')).toHaveCount(0);

  // given up on: it says why, always visible, with what its writer can do
  await send("never got there");
  const second = (await held()).at(-1);
  const reason = "remote.example couldn't be reached for 4 hours, so this wasn't sent.";
  await told({
    guid: second.guid,
    nonce: second.nonce,
    channelId: 10,
    state: "failed",
    queued: { ...second, state: "failed", code: "federation_instance_unreachable", message: reason },
  });
  const failed = rowOf("never got there");
  await expect(failed.locator("[data-federation-delivery=failed]")).toBeVisible();
  await expect(failed.locator("[data-queued-failure]")).toContainText(`Not sent: ${reason}`);
  // the actions read as part of that line, not as headings beside it
  const sizes = await failed
    .locator("[data-queued-failure]")
    .evaluate((line) => [line, ...line.querySelectorAll("button")].map((part) => getComputedStyle(part).fontSize));
  expect(new Set(sizes).size).toBe(1);

  // sent again, with the instance back: it goes as the message it always was
  await page.evaluate(() => ((window as any).regression.heldSends.enabled = false));
  await failed.getByRole("button", { name: "Send again", exact: true }).click();
  await expect(page.locator('[data-message-id="90000"]')).toContainText("never got there");
  await expect(page.locator("[data-queued-failure]")).toHaveCount(0);
  await expect(failed).toHaveCount(1);

  // and one its writer discards is gone, here and on the server
  await page.evaluate(() => ((window as any).regression.heldSends.enabled = true));
  await send("changed my mind");
  const third = (await held()).at(-1);
  await told({
    guid: third.guid,
    nonce: third.nonce,
    channelId: 10,
    state: "failed",
    queued: { ...third, state: "failed", message: "You can't post here." },
  });
  await rowOf("changed my mind").getByRole("button", { name: "Discard", exact: true }).click();
  await expect(rowOf("changed my mind")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).regression.heldSends.discarded)).toEqual([third.guid]);
});

test("a message reads as sending only until our instance has it, then its clock says where it stands elsewhere", async ({
  page,
}) => {
  await page.goto("/tests/regression/index.html?composer&delaySend");
  await expect(page.locator('[data-message-id="1000"]')).toBeVisible();
  const sending = (row: Locator) => row.getByText("Sending...", { exact: true });
  const mark = (row: Locator) => row.locator("[data-federation-delivery]");

  // until our instance answers: italic, and its header says so beside the time
  const input = page.locator('[contenteditable="true"]');
  await input.fill("not answered yet");
  await input.press("Enter");
  const unanswered = page.locator("[data-message-id]").filter({ hasText: "not answered yet" });
  await expect(unanswered.getByText("not answered yet")).toHaveCSS("font-style", "italic");
  await expect(sending(unanswered)).toHaveCount(1);
  await page.evaluate(() => (window as any).regression.pendingSends[0].resolve());
  const answered = page.locator('[data-message-id="90000"]');
  await expect(answered.getByText("not answered yet")).toHaveCSS("font-style", "normal");
  await expect(sending(answered)).toHaveCount(0);

  const at = await page.evaluate(() => {
    const control = (window as any).regression;
    const now = Date.now();
    // the viewer's own, one after the other: the first has a header, the second is grouped under it
    control.emit(8400, 10, 1, undefined, { content: "first on its way", createdAt: now });
    control.emit(8401, 10, 1, undefined, { content: "second on its way", createdAt: now + 1000 });
    return now;
  });
  /** what the server tells the writer of where a message stands at one instance */
  const told = (id: number, domain: string, state: string, later: number) =>
    page.evaluate((update) => (window as any).regression.deliver("federation:delivery:updated", update), {
      kind: "message",
      id,
      channelId: 10,
      domain,
      state,
      at: at + later,
    });
  const header = page.locator('[data-message-id="8400"]');
  const grouped = page.locator('[data-message-id="8401"]');

  // sent to nowhere else, as far as anyone has said: plain messages with no mark
  await expect(mark(header)).toHaveCount(0);

  // on their way to another instance, or being tried again: sent here, so plain, with the clock in view
  await told(8400, "remote.example", "pending", 1);
  await told(8401, "remote.example", "retrying", 1);
  await page.mouse.move(0, 0);
  for (const [row, text] of [
    [header, "first on its way"],
    [grouped, "second on its way"],
  ] as const) {
    await expect(mark(row)).toHaveAttribute("data-federation-delivery", "sending");
    await expect(mark(row)).toHaveCSS("opacity", "1");
    await expect(row.getByText(text)).toHaveCSS("font-style", "normal");
    await expect(sending(row)).toHaveCount(0);
  }

  // someone else's, whose standing an instance admin is shown: the clock too
  await page.evaluate((createdAt) => {
    (window as any).regression.emit(8402, 10, 2, undefined, { content: "theirs on its way", createdAt });
  }, at + 2000);
  await told(8402, "remote.example", "pending", 1);
  const theirs = page.locator('[data-message-id="8402"]');
  await expect(mark(theirs)).toHaveAttribute("data-federation-delivery", "sending");
  await expect(mark(theirs)).toHaveCSS("opacity", "1");

  // one instance of two taking it isn't the end of it
  await told(8400, "other.example", "delivered", 2);
  await expect(mark(header)).toHaveAttribute("data-federation-delivery", "sending");

  // every instance has it: its tick waits for the row to be hovered
  await told(8400, "remote.example", "delivered", 3);
  await expect(mark(header)).toHaveAttribute("data-federation-delivery", "delivered");
  await expect(mark(header)).toHaveCSS("opacity", "0");
  await header.hover();
  await expect(mark(header)).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);

  // refused: the warning is there without hovering
  await told(8401, "remote.example", "failed", 3);
  await expect(mark(grouped)).toHaveAttribute("data-federation-delivery", "failed");
  await expect(mark(grouped)).toHaveCSS("opacity", "1");
});
