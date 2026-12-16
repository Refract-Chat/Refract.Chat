import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { ApiService } from "../src/index";
import { BotEndpoint } from "../src/endpoints/bot";
import { USERNAME_PATTERN, usernameFromName } from "../src/guid";
import {
  BOT_ALLOWED_CHANNEL_PERMISSIONS,
  BOT_ALLOWED_SERVER_PERMISSIONS,
  channelPermissions,
  serverPermissions,
} from "../src/types/permissions";

describe("server bots SDK", () => {
  it("supports scoped uploads and voice without administration, delegation or voice moderation", () => {
    assert.equal(BOT_ALLOWED_SERVER_PERMISSIONS, serverPermissions.view_audit_log);
    assert.equal(BOT_ALLOWED_SERVER_PERMISSIONS & (serverPermissions.create_bots | serverPermissions.server_admin), 0n);
    assert.equal(
      BOT_ALLOWED_CHANNEL_PERMISSIONS &
        (channelPermissions.move_members |
          channelPermissions.mute_members |
          channelPermissions.deafen_members |
          channelPermissions.use_slash_commands),
      0n,
    );
    assert.equal(BOT_ALLOWED_CHANNEL_PERMISSIONS & channelPermissions.send_messages, channelPermissions.send_messages);
    for (const key of ["upload_files", "connect", "speak", "video", "stream"] as const)
      assert.equal(BOT_ALLOWED_CHANNEL_PERMISSIONS & channelPermissions[key], channelPermissions[key]);
  });

  it("previews exact caps and uploads avatars as bytes to the human management endpoint", async () => {
    const calls: any[][] = [];
    const endpoint = new BotEndpoint({
      post: async (...args: any[]) => {
        calls.push(args);
        return {};
      },
      delete: async (...args: any[]) => {
        calls.push(args);
        return {};
      },
    } as any);
    const input = { roleIds: [5], serverPermissionMask: "0", channelPermissionMask: "3" };
    await endpoint.preview(42, input);
    const file = new Blob([new Uint8Array([0, 128, 255])], { type: "image/png" });
    await endpoint.uploadAvatar(42, 7, file, "bot & avatar.png");
    await endpoint.removeAvatar(42, 7);
    assert.deepEqual(calls[0], ["/server/42/bots/preview", input]);
    assert.equal(calls[1][0], "/server/42/bots/7/avatar");
    assert.deepEqual(await calls[1][1].arrayBuffer(), await file.arrayBuffer());
    assert.equal(calls[1][2].headers["Content-Type"], "application/octet-stream");
    assert.equal(calls[1][2].params.filename, "bot & avatar.png");
    assert.deepEqual(calls[2], ["/server/42/bots/7/avatar"]);
  });

  it("scopes lifecycle requests to the supplied server, and returns issued secrets directly without retaining them", async () => {
    const calls: unknown[][] = [];
    const response = { success: true, bot: { id: 7, serverId: 42 }, token: "one-time-secret" };
    const client: any = Object.fromEntries(
      ["get", "post", "patch", "delete"].map((verb) => [
        verb,
        async (...args: unknown[]) => {
          calls.push([verb, ...args]);
          return response;
        },
      ]),
    );
    const endpoint = new BotEndpoint(client);
    const input = { name: "Announcements", roleIds: [5], serverPermissionMask: "0", channelPermissionMask: "3" };
    await endpoint.list(42);
    assert.equal((await endpoint.create(42, input)).token, response.token);
    await endpoint.update(42, 7, { enabled: false });
    assert.equal((await endpoint.rotateToken(42, 7)).token, response.token);
    await endpoint.remove(42, 7);
    assert.deepEqual(calls, [
      ["get", "/server/42/bots"],
      ["post", "/server/42/bots", input],
      ["patch", "/server/42/bots/7", { enabled: false }],
      ["post", "/server/42/bots/7/rotate-token", {}],
      ["delete", "/server/42/bots/7"],
    ]);
    assert.deepEqual(Object.keys(endpoint), ["client"]);
    assert.ok(new ApiService().bots instanceof BotEndpoint);
  });

  it("checks handles and saves profiles through the bot's management routes", async () => {
    const calls: unknown[][] = [];
    const client: any = Object.fromEntries(
      ["get", "patch"].map((verb) => [
        verb,
        async (...args: unknown[]) => {
          calls.push([verb, ...args]);
          return {};
        },
      ]),
    );
    const endpoint = new BotEndpoint(client);
    await endpoint.checkUsername(42, "rain bot&x");
    await endpoint.checkUsername(42, "RainBot", 7);
    await endpoint.updateProfile(42, 7, { bio: "Forecasts", banner: 9, customCss: null });
    assert.deepEqual(calls, [
      ["get", "/server/42/bots/username", { params: { username: "rain bot&x" } }],
      ["get", "/server/42/bots/username", { params: { username: "RainBot", botId: 7 } }],
      ["patch", "/server/42/bots/7/profile", { bio: "Forecasts", banner: 9, customCss: null }],
    ]);
  });

  it("suggests a valid handle from a bot's name", () => {
    assert.equal(usernameFromName("Rain Bot"), "Rain_Bot");
    assert.equal(usernameFromName("  Café   au  lait! "), "Cafe_au_lait");
    assert.equal(usernameFromName("__.dots.__"), "dots");
    assert.equal(usernameFromName("🤖✨"), "");
    const long = usernameFromName("a very long bot name that keeps on going and going");
    assert.ok(USERNAME_PATTERN.test(long));
    assert.equal(long, "a_very_long_bot_name_that_keeps");
  });
});
