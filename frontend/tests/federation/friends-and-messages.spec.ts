import { expect, test } from "@playwright/test";
import {
  composer,
  conversationRow,
  federationInstances,
  openFriendsHome,
  openApp,
  register,
  sendAndReceive,
} from "./helpers";

test("remote friends can request, accept and exchange live DMs across two instances", async ({
  browser,
  contextOptions,
  request,
}) => {
  const [a, b] = federationInstances();
  const alice = await register(request, a, "alice");
  const bob = await register(request, b, "bob");
  const aliceAddress = `${alice.user.username}@${a.domain}`;
  const bobAddress = `${bob.user.username}@${b.domain}`;
  const aliceName = alice.user.displayName || aliceAddress;
  const bobName = bob.user.displayName || bobAddress;
  // conversation rows show the handle without its @instance; the instance is a separate pill
  const aliceRowName = alice.user.displayName || alice.user.username;
  const bobRowName = bob.user.displayName || bob.user.username;
  const aliceContext = await browser.newContext({ ...contextOptions, storageState: alice.storageState });
  try {
    const bobContext = await browser.newContext({ ...contextOptions, storageState: bob.storageState });
    try {
      const aliceApp = await openApp(aliceContext, a);
      const bobApp = await openApp(bobContext, b);
      const alicePage = aliceApp.page;
      const bobPage = bobApp.page;
      const sentRequest = alicePage.getByRole("listitem", { name: `Friend request to ${bobName}`, exact: true });

      await test.step("find the remote user and send a friend request through the UI", async () => {
        await openFriendsHome(alicePage);
        await openFriendsHome(bobPage);
        await alicePage.getByRole("button", { name: "Add friend", exact: true }).click();
        await alicePage.getByPlaceholder("Username, ID or username@instance").fill(bobAddress);
        const result = alicePage.getByRole("button").filter({ has: alicePage.getByText(bobAddress, { exact: true }) });
        await expect(result).toBeVisible();
        await result.click();
        await expect(alicePage.getByText("Friend request sent!", { exact: true })).toBeVisible();
        await alicePage.getByRole("button", { name: /^Sent requests/ }).click();
        await expect(sentRequest).toBeVisible();
        await expect(sentRequest).toContainText("Request sent");
      });

      await test.step("receive and accept the request without refreshing either browser", async () => {
        await expect
          .poll(() => bobApp.events)
          .toContainEqual({
            name: "friend:request",
            payload: expect.objectContaining({ initiator: expect.objectContaining({ guid: alice.user.guid }) }),
          });
        const incoming = bobPage.getByRole("listitem", { name: `Friend request from ${aliceName}`, exact: true });
        await expect(incoming).toBeVisible();
        await incoming.getByRole("button", { name: "Accept", exact: true }).click();
        await expect(incoming).toHaveCount(0);
        await expect
          .poll(() => aliceApp.events)
          .toContainEqual({
            name: "friend:accept",
            payload: expect.objectContaining({ friend: expect.objectContaining({ guid: bob.user.guid }) }),
          });
        await expect(sentRequest).toHaveCount(0);
        await expect(alicePage.getByRole("button", { name: /^Sent requests/ })).toHaveCount(0);
        await expect(
          conversationRow(alicePage, bobRowName).getByRole("img", { name: `Federated from ${b.domain}`, exact: true }),
        ).toBeVisible();
        await expect(
          conversationRow(bobPage, aliceRowName).getByRole("img", { name: `Federated from ${a.domain}`, exact: true }),
        ).toBeVisible();
      });

      await test.step("open the same DM on both instances before sending anything", async () => {
        await conversationRow(alicePage, bobRowName).click();
        await expect(composer(alicePage)).toBeEditable();
        // wait for the remote copy before clicking; simultaneous creation could create two conversations.
        await expect.poll(() => bobApp.events.map((event) => event.name)).toContain("channel:private:created");
        await expect(
          bobPage.getByRole("button", { name: `Hide conversation with ${aliceRowName}`, exact: true }),
        ).toBeVisible();
        await conversationRow(bobPage, aliceRowName).click();
        await expect(composer(bobPage)).toBeEditable();
      });

      await test.step("show typing from the other instance in both DMs", async () => {
        await composer(alicePage).fill("typing from alice");
        await expect(bobPage.getByTestId("typing-indicator")).toContainText("is typing");
        await composer(alicePage).fill("");
        await composer(bobPage).fill("typing from bob");
        await expect(alicePage.getByTestId("typing-indicator")).toContainText("is typing");
        await composer(bobPage).fill("");
      });

      await test.step("deliver text in both directions over the real browser sockets", async () => {
        await sendAndReceive(alicePage, bobPage, bobApp.events, `hello from ${aliceAddress}`);
        await sendAndReceive(bobPage, alicePage, aliceApp.events, `reply from ${bobAddress}`);
      });
    } finally {
      await bobContext.close();
    }
  } finally {
    await aliceContext.close();
  }
});
