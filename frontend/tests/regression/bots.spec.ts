import { expect, test, type Page } from "./test";
import { clockTest } from "./clock";

const bot = {
  id: 7,
  userId: 70,
  serverId: 1,
  name: "Release bot",
  username: "Release_bot",
  description: null,
  roleIds: [3],
  serverPermissionMask: "0",
  channelPermissionMask: "3",
  enabled: true,
  createdBy: 1,
  createdAt: 1,
  lastUsedAt: null,
  expiresAt: 2_000_000_000_000,
  status: "active",
  statusReason: null,
  authorizedBy: 1,
  authorizedByName: "owner",
  icon: null,
};
const secret = "test-only-issued-bot-secret";
const limits = { server: { used: 1, max: 50 }, creator: { used: 1, max: 10 } };
const preview = {
  serverPermissionMask: "0",
  channels: [
    { id: 10, name: "announcements", type: "SERVER_TEXT", permissions: "3" },
    { id: 11, name: "private-review", type: "SERVER_TEXT", permissions: "0" },
  ],
};

/** Handle checks, answering that these (ignoring case) are taken; the asked handles are kept. */
async function routeHandles(page: Page, taken: string[] = []) {
  const asked: Array<{ username: string; botId: string | null }> = [];
  await page.route("**/api/v1/server/*/bots/username?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const username = params.get("username")!;
    asked.push({ username, botId: params.get("botId") });
    const available = !taken.some((name) => name.toLowerCase() === username.toLowerCase());
    return route.fulfill({ json: { success: true, username, available } });
  });
  return asked;
}

async function openBots(page: Page, suffix = "", taken: string[] = []) {
  await page.route("**/api/v1/server/*/bots/preview", (route) => route.fulfill({ json: { success: true, preview } }));
  const asked = await routeHandles(page, taken);
  await page.goto(`/tests/regression/bots.html${suffix}`);
  return asked;
}

async function createDraft(page: Page, avatar?: Buffer) {
  await page.getByRole("button", { name: "Create bot", exact: true }).click();
  await page.getByRole("textbox", { name: "Bot name", exact: true }).fill(bot.name);
  await expect(page.getByText(`@${bot.username} is available`, { exact: true })).toBeVisible();
  if (avatar)
    await page
      .getByLabel("Avatar (optional)")
      .setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: avatar });
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Owner", exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Admin", exact: true })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Announcements", exact: true }).check();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "View audit log", exact: true })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: /^Upload files/ })).toBeEnabled();
  await expect(page.getByRole("checkbox", { name: /^Connect/ })).toBeEnabled();
  await page.getByRole("checkbox", { name: /^Send messages/ }).check();
  await page.getByRole("button", { name: "Next", exact: true }).click();
}

test("bot creation reviews constrained access and never persists the issued token", async ({ page }) => {
  let created = false;
  await page.route("**/api/v1/server/1/bots", async (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({
        name: bot.name,
        username: bot.username,
        description: null,
        roleIds: [3],
        serverPermissionMask: "0",
        channelPermissionMask: "3",
      });
      created = true;
      await route.fulfill({ json: { success: true, bot, token: secret } });
    } else await route.fulfill({ json: { success: true, bots: created ? [bot] : [], limits } });
  });
  await openBots(page);
  await createDraft(page);
  await expect(page.getByText("Server access: No privileged server actions")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create bot and token", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );
  expect(created).toBe(false);
  await page.getByRole("button", { name: "Create bot and token", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveValue(secret);
  const storage = await page.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  );
  expect(storage).not.toContain(secret);
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.getByRole("button", { name: "Open settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: bot.name, exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveCount(0);
});

test("a bot made for a server on another instance says where it lives and where to connect it", async ({ page }) => {
  let created = false;
  await page.route("**/api/v1/server/1/bots", async (route) => {
    if (route.request().method() === "POST") {
      created = true;
      await route.fulfill({ json: { success: true, bot, token: secret } });
    } else await route.fulfill({ json: { success: true, bots: created ? [bot] : [], limits } });
  });
  await openBots(page, "?instance=remote.example");
  await createDraft(page);
  await page.getByRole("button", { name: "Create bot and token", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveValue(secret);
  // the token is that instance's: a bot pointed at this one would be refused
  await expect(page.getByRole("note")).toHaveText(
    "This bot lives on remote.example, where this server is. Connect it to https://remote.example, not to this instance: its token works only there.",
  );
  await page.getByRole("button", { name: "Done", exact: true }).click();
  // its account, and so its handle, is there too
  await page.getByRole("button", { name: "Edit access", exact: true }).click();
  await expect(
    page.getByText("The bot's current handle. Handles are unique on remote.example.", { exact: true }),
  ).toBeVisible();
});

test("a bot's token for a server of this instance names no other", async ({ page }) => {
  await page.route("**/api/v1/server/1/bots", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ json: { success: true, bot, token: secret } })
      : route.fulfill({ json: { success: true, bots: [], limits } }),
  );
  await openBots(page);
  await createDraft(page);
  await page.getByRole("button", { name: "Create bot and token", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveValue(secret);
  await expect(page.getByRole("note")).toHaveCount(0);
});

test("server status explains suspended approval and quotas prevent another creation", async ({ page }) => {
  await page.route("**/api/v1/server/1/bots", (route) =>
    route.fulfill({
      json: {
        success: true,
        bots: [
          {
            ...bot,
            status: "suspended",
            statusReason: "The approving member no longer has Create bots permission.",
            authorizedBy: 2,
            authorizedByName: "Reviewer",
          },
        ],
        limits: { server: { used: 50, max: 50 }, creator: { used: 2, max: 10 } },
      },
    }),
  );
  await openBots(page);
  await expect(page.getByText("Suspended", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );
  await expect(
    page.getByText("The approving member no longer has Create bots permission.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Reviewer", { exact: true })).toBeVisible();
  await expect(page.getByText(/Server bots: 50\/50/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Create bot", exact: true })).toBeDisabled();
});

test("a stale access preview cannot authorize a changed draft", async ({ page }) => {
  const pending: Array<{ resolve: () => Promise<void>; input: any }> = [];
  await page.route("**/api/v1/server/1/bots", (route) => route.fulfill({ json: { success: true, bots: [], limits } }));
  await page.route("**/api/v1/server/1/bots/preview", async (route) => {
    const input = route.request().postDataJSON();
    await new Promise<void>((done) =>
      pending.push({
        input,
        resolve: async () => {
          await route.fulfill({
            json: {
              success: true,
              preview: {
                serverPermissionMask: "0",
                channels: [
                  {
                    id: 10,
                    name: input.channelPermissionMask === "3" ? "stale-channel" : "current-channel",
                    type: "SERVER_TEXT",
                    permissions: input.channelPermissionMask,
                  },
                ],
              },
            },
          });
          done();
        },
      }),
    );
  });
  await routeHandles(page);
  await page.goto("/tests/regression/bots.html");
  await createDraft(page);
  await expect.poll(() => pending.length).toBe(1);
  await expect(page.getByRole("button", { name: "Create bot and token" })).toBeDisabled();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("checkbox", { name: /^Send messages/ }).uncheck();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect.poll(() => pending.length).toBe(2);
  await pending[0].resolve();
  await expect(page.getByRole("button", { name: "Create bot and token" })).toBeDisabled();
  await expect(page.getByText("stale-channel", { exact: true })).toHaveCount(0);
  await pending[1].resolve();
  await expect(page.getByText("current-channel", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create bot and token" })).toBeEnabled();
});

for (const uploadFails of [false, true])
  test(`optional avatar ${uploadFails ? "failure preserves the issued token" : "uploads raw bytes and can be removed"}`, async ({
    page,
  }) => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNXsAAAAASUVORK5CYII=",
      "base64",
    );
    const icon = { id: 99, url: "/bot-avatar.png", extension: "png" };
    let uploaded = false;
    let removed = false;
    await page.route("**/bot-avatar.png", (route) => route.fulfill({ body: png, contentType: "image/png" }));
    await page.route("**/api/v1/server/1/bots**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/avatar")) {
        if (route.request().method() === "POST") {
          expect(route.request().headers()["content-type"]).toBe("application/octet-stream");
          expect(route.request().postDataBuffer()).toEqual(png);
          uploaded = true;
          await route.fulfill(
            uploadFails
              ? {
                  status: 400,
                  json: { success: false, error: { code: "invalid_parameters", message: "Image rejected" } },
                }
              : { json: { success: true, bot: { ...bot, icon } } },
          );
        } else {
          removed = true;
          await route.fulfill({ json: { success: true, bot } });
        }
      } else if (route.request().method() === "POST")
        await route.fulfill({ json: { success: true, bot, token: secret } });
      else await route.fulfill({ json: { success: true, bots: [], limits } });
    });
    await openBots(page);
    await createDraft(page, png);
    await page.getByRole("button", { name: "Create bot and token" }).click();
    await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveValue(secret);
    expect(uploaded).toBe(true);
    if (uploadFails) await expect(page.getByText(/Bot created, but its avatar could not be uploaded/)).toBeVisible();
    else {
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await page.getByRole("button", { name: "Remove avatar", exact: true }).click();
      await expect(page.getByRole("button", { name: "Remove avatar", exact: true })).toHaveCount(0);
      expect(removed).toBe(true);
    }
  });

test("an existing avatar updates through its button and the same file can be selected again", async ({ page }) => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNXsAAAAASUVORK5CYII=",
    "base64",
  );
  let uploads = 0;
  const icon = { id: 99, url: "/bot-avatar.png", extension: "png" };
  await page.route("**/bot-avatar*.png", (route) => route.fulfill({ body: png, contentType: "image/png" }));
  await page.route("**/api/v1/server/1/bots**", async (route) => {
    if (route.request().method() === "POST") {
      expect(new URL(route.request().url()).pathname).toBe("/api/v1/server/1/bots/7/avatar");
      expect(route.request().headers()["content-type"]).toBe("application/octet-stream");
      expect(route.request().postDataBuffer()).toEqual(png);
      uploads++;
      await route.fulfill({
        json: { success: true, bot: { ...bot, icon: { ...icon, url: `/bot-avatar-${uploads}.png` } } },
      });
    } else await route.fulfill({ json: { success: true, bots: [{ ...bot, icon }], limits } });
  });
  await openBots(page);
  const input = page.getByLabel(`Upload avatar for ${bot.name}`);
  const update = page.getByRole("button", { name: "Update avatar", exact: true });
  await expect(update).toBeVisible();
  await expect(input).toBeHidden();
  for (let attempt = 1; attempt <= 2; attempt++) {
    const picker = page.waitForEvent("filechooser");
    await update.click();
    await (await picker).setFiles({ name: "avatar.png", mimeType: "image/png", buffer: png });
    await expect(page.locator("article img")).toHaveAttribute("src", new RegExp(`bot-avatar-${attempt}\\.png$`));
    await expect(update).toBeEnabled();
    await expect(input).toHaveValue("");
    expect(uploads).toBe(attempt);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );
});

clockTest("removing a bot requires a full five-second hold and releasing early resets it", async ({ page }) => {
  let removed = 0;
  await page.route("**/api/v1/server/1/bots**", async (route) => {
    if (route.request().method() === "DELETE") {
      removed++;
      await route.fulfill({ json: { success: true } });
    } else await route.fulfill({ json: { success: true, bots: [bot], limits } });
  });
  await openBots(page);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", { name: "Remove bot" });
  const hold = confirmation.getByTitle("Press and hold for 5 seconds");
  await hold.click();
  expect(removed).toBe(0);
  await hold.hover();
  await page.mouse.down();
  await page.clock.fastForward(1500);
  await expect(hold).toContainText("Keep holding... 4");
  await page.mouse.up();
  await expect(hold).toHaveAccessibleName("Hold to remove bot");
  await page.clock.fastForward(5000);
  expect(removed).toBe(0);
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  // Keyboard activation uses the same full hold, including after reopening.
  await hold.focus();
  await page.keyboard.down("Space");
  await page.clock.fastForward(4900);
  await expect(hold).toContainText("Keep holding... 1");
  expect(removed).toBe(0);
  await page.clock.fastForward(200);
  await page.keyboard.up("Space");
  await expect(page.getByText("No bots yet.", { exact: true })).toBeVisible();
  expect(removed).toBe(1);
});

test("rotation and removal require confirmation and switching server discards the secret", async ({ page }) => {
  let rotated = 0;
  let removed = 0;
  await page.route("**/api/v1/server/*/bots**", async (route) => {
    if (route.request().method() === "POST") {
      rotated++;
      await route.fulfill({ json: { success: true, bot, token: secret } });
    } else if (route.request().method() === "DELETE") {
      removed++;
      await route.fulfill({ json: { success: true } });
    } else await route.fulfill({ json: { success: true, bots: [bot], limits } });
  });
  await openBots(page);
  await page.getByRole("button", { name: "Regenerate token", exact: true }).click();
  expect(rotated).toBe(0);
  await page.getByRole("alertdialog").getByRole("button", { name: "Regenerate token" }).click();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveValue(secret);
  await page.getByRole("button", { name: "Switch server", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveCount(0);
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  expect(removed).toBe(0);
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  expect(removed).toBe(0);
});

test("an in-flight token issuance cannot surface in another server", async ({ page }) => {
  let finish: (() => Promise<void>) | undefined;
  await page.route("**/api/v1/server/*/bots", async (route) => {
    if (route.request().method() === "POST") {
      await new Promise<void>((resolve) => {
        finish = async () => {
          await route.fulfill({ json: { success: true, bot, token: secret } });
          resolve();
        };
      });
    } else await route.fulfill({ json: { success: true, bots: [], limits } });
  });
  await openBots(page);
  await createDraft(page);
  await page.getByRole("button", { name: "Create bot and token", exact: true }).click();
  await expect.poll(() => !!finish).toBe(true);
  await page.getByRole("button", { name: "Switch server", exact: true }).click();
  await finish!();
  await expect(page.getByText("No bots yet.", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveCount(0);
});

test("editing a bot preserves channel privileges that come from overrides rather than role defaults", async ({
  page,
}) => {
  let saved: any;
  await page.route("**/api/v1/server/1/bots**", async (route) => {
    if (route.request().method() === "PATCH") {
      saved = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, bot: { ...bot, ...saved } } });
    } else await route.fulfill({ json: { success: true, bots: [bot], limits } });
  });
  await openBots(page, "?overrideOnly");
  await page.getByRole("button", { name: "Edit access", exact: true }).click();
  await page.getByRole("textbox", { name: "Bot name", exact: true }).fill("Renamed bot");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /^Send messages/ })).toBeEnabled();
  await expect(page.getByRole("checkbox", { name: /^Send messages/ })).toBeChecked();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Channel privilege limits: View channels, Send messages", { exact: true })).toBeVisible();
  await expect(page.getByText("Default channel access: View channels", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save access", exact: true }).click();
  // The review already shows the new name; the bot card confirms the save completed.
  await expect(page.getByRole("article").getByRole("heading", { name: "Renamed bot", exact: true })).toBeVisible();
  expect(saved.channelPermissionMask).toBe("3");
  // renaming keeps the handle unless it is changed too
  expect(saved).not.toHaveProperty("username");
});

test("a new bot's handle follows its name until typed, and a taken handle can't be used", async ({ page }) => {
  let created: any;
  await page.route("**/api/v1/server/1/bots", async (route) => {
    if (route.request().method() === "POST") {
      created = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, bot: { ...bot, username: created.username }, token: secret } });
    } else await route.fulfill({ json: { success: true, bots: [], limits } });
  });
  const asked = await openBots(page, "", ["Weather_Bot"]);
  await page.getByRole("button", { name: "Create bot", exact: true }).click();
  const handle = page.getByRole("textbox", { name: "Handle", exact: true });
  const next = page.getByRole("button", { name: "Next", exact: true });
  await page.getByRole("textbox", { name: "Bot name", exact: true }).fill("Weather Bot!");
  await expect(handle).toHaveValue("Weather_Bot");
  await expect(page.getByText("@Weather_Bot is already taken", { exact: true })).toBeVisible();
  await expect(handle).toHaveAttribute("aria-invalid", "true");
  await expect(next).toBeDisabled();

  await handle.fill("bad handle");
  await expect(page.getByText("Use up to 32 letters, numbers, underscores, dots and dashes.")).toBeVisible();
  await expect(next).toBeDisabled();
  await handle.fill("Forecaster");
  await expect(page.getByText("@Forecaster is available", { exact: true })).toBeVisible();
  // once typed, the handle stays put while the name changes
  await page.getByRole("textbox", { name: "Bot name", exact: true }).fill("Weather");
  await expect(handle).toHaveValue("Forecaster");
  await expect(next).toBeEnabled();
  // a handle that can't be one is never sent to be checked
  expect(asked.map((entry) => entry.username)).not.toContain("bad handle");
  expect(asked.every((entry) => entry.botId === null)).toBe(true);

  await next.click();
  await page.getByRole("checkbox", { name: "Announcements", exact: true }).check();
  await next.click();
  await next.click();
  await expect(page.getByText("@Forecaster", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Create bot and token", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveValue(secret);
  expect(created).toMatchObject({ name: "Weather", username: "Forecaster" });
});

test("an existing bot's handle is renamed through its settings, checked against its own", async ({ page }) => {
  let saved: any;
  await page.route("**/api/v1/server/1/bots**", async (route) => {
    if (route.request().method() === "PATCH") {
      saved = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, bot: { ...bot, ...saved } } });
    } else await route.fulfill({ json: { success: true, bots: [bot], limits } });
  });
  const asked = await openBots(page);
  await expect(page.getByText("@Release_bot", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit access", exact: true }).click();
  const handle = page.getByRole("textbox", { name: "Handle", exact: true });
  await expect(handle).toHaveValue("Release_bot");
  await expect(page.getByText("The bot's current handle. Handles are unique on this instance.")).toBeVisible();
  // its name no longer drives the handle
  await page.getByRole("textbox", { name: "Bot name", exact: true }).fill("Deploys");
  await expect(handle).toHaveValue("Release_bot");
  expect(asked).toEqual([]);
  await handle.fill("Deployer");
  await expect(page.getByText("@Deployer is available", { exact: true })).toBeVisible();
  expect(asked.at(-1)).toEqual({ username: "Deployer", botId: "7" });
  for (let step = 0; step < 3; step++) await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Save access", exact: true }).click();
  await expect(page.getByRole("article").getByText("@Deployer", { exact: true })).toBeVisible();
  expect(saved).toMatchObject({ name: "Deploys", username: "Deployer" });
});

test("an access save that revoked the old token asks for regeneration without issuing a secret automatically", async ({
  page,
}) => {
  let rotations = 0;
  await page.route("**/api/v1/server/1/bots**", async (route) => {
    if (route.request().method() === "PATCH") {
      await route.fulfill({ json: { success: true, bot: { ...bot, expiresAt: null } } });
    } else if (route.request().method() === "POST") {
      rotations++;
      await route.fulfill({ json: { success: true, bot, token: secret } });
    } else await route.fulfill({ json: { success: true, bots: [{ ...bot, createdBy: 2 }], limits } });
  });
  await openBots(page);
  await page.getByRole("button", { name: "Edit access", exact: true }).click();
  for (let step = 0; step < 3; step++) await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Save access", exact: true }).click();
  await expect(
    page.getByText("No active token. Regenerate a token to connect this bot.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveCount(0);
  expect(rotations).toBe(0);
  await page.getByRole("button", { name: "Regenerate token", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Regenerate token" }).click();
  await expect(page.getByRole("textbox", { name: "New bot token" })).toHaveValue(secret);
  expect(rotations).toBe(1);
});

test("voice privileges are offered like any other and an edit keeps the ones left on", async ({ page }) => {
  let saved: any;
  // view, send, connect, speak, video and share screen
  const voiceBot = { ...bot, channelPermissionMask: "1e3" };
  await page.route("**/api/v1/server/1/bots**", async (route) => {
    if (route.request().method() === "PATCH") {
      saved = route.request().postDataJSON();
      await route.fulfill({ json: { success: true, bot: { ...voiceBot, ...saved } } });
    } else {
      await route.fulfill({ json: { success: true, bots: [voiceBot], limits } });
    }
  });
  await openBots(page);
  await page.getByRole("button", { name: "Edit access", exact: true }).click();
  await page.getByRole("textbox", { name: "Bot name", exact: true }).fill("Music helper");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  for (const name of [/^Connect/, /^Speak/, /^Video/, /^Share screen/]) {
    await expect(page.getByRole("checkbox", { name })).toBeEnabled();
    await expect(page.getByRole("checkbox", { name })).toBeChecked();
  }
  await page.getByRole("checkbox", { name: /^Speak/ }).uncheck();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Save access", exact: true }).click();
  await expect(page.getByRole("article").getByRole("heading", { name: "Music helper", exact: true })).toBeVisible();
  expect(saved.channelPermissionMask).toBe("1a3");
});

test("opened at one bot, the tab goes straight to its editor, or says why it can't", async ({ page }) => {
  await page.route("**/api/v1/server/1/bots", (route) =>
    route.fulfill({ json: { success: true, bots: [bot], limits } }),
  );
  await openBots(page, "?openBot=70");
  await expect(page.getByRole("heading", { name: "Edit Release bot", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Handle", exact: true })).toHaveValue("Release_bot");
  await page.getByRole("button", { name: "Back to bots" }).click();
  await expect(page.getByRole("heading", { name: bot.name, exact: true })).toBeVisible();
  // taken once: settings opened again start from the list
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.getByRole("button", { name: "Open settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: bot.name, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Edit Release bot", exact: true })).toHaveCount(0);

  await openBots(page, "?openBot=99");
  await expect(page.getByText("That bot isn't one you manage, or it has been removed.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: bot.name, exact: true })).toBeVisible();
});
