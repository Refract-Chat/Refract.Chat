import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import {
  COLOR_THEMES,
  MAX_COLOR_CSS_LENGTH,
  MAX_EMOJI_PACK_PREFERENCES,
  MAX_EMOJI_USAGE_ENTRIES,
  MAX_EMOJI_USAGE_KEY_LENGTH,
  MAX_ENTRANCE_SOUNDS,
  MAX_PINNED_REACTIONS,
  SPELLCHECK_LANGUAGES,
  STANDARD_EMOJI_PACK_ID,
} from "@refract-chat/sdk";

import { createTestServer, createTestUser, apiFetch, generateTestToken, befriend } from "../helpers";
import { TINY_PNG_DATA_URL } from "../images";
import EmailUserAuthService from "../../src/services/auth/email";
import ServerService from "../../src/services/server";
import UserService from "../../src/services/user";

let httpServer: http.Server;
let baseUrl: string;

describe("user api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  it("auth email - register and login (happy path)", async () => {
    const { res: registerRes, json: registerJson } = await apiFetch(baseUrl, "/auth/email/register", {
      method: "POST",
      body: { email: "apiuser@example.org", password: "pass123" },
    });

    assert.strictEqual(registerRes.status, 200);
    assert.strictEqual(registerJson.success, true);
    assert.ok(registerJson.user.id, "user returned");

    // login via API (correct password)
    const { res: loginRes, json: loginJson } = await apiFetch(baseUrl, "/auth/email/login", {
      method: "POST",
      body: { email: "apiuser@example.org", password: "pass123" },
    });

    assert.strictEqual(loginRes.status, 200);
    assert.strictEqual(loginJson.success, true);
    assert.ok(loginJson.user, "user returned on login");

    // login via API (wrong password) -> should return 500 with error message
    const { res: failRes } = await apiFetch(baseUrl, "/auth/email/login", {
      method: "POST",
      body: { email: "apiuser@example.org", password: "wrong" },
    });

    assert.strictEqual(failRes.status, 401);
  });

  it("auth email - password reset via API", async () => {
    const email = "apitestreset@test.com";
    const password = "startpass";

    // register first
    await apiFetch(baseUrl, "/auth/email/register", {
      method: "POST",
      body: { email, password },
    });

    // trigger request-reset endpoint
    const { res: reqRes, json: reqJson } = await apiFetch(baseUrl, "/auth/email/reset/request", {
      method: "POST",
      body: { email },
    });
    assert.strictEqual(reqRes.status, 200);
    assert.strictEqual(reqJson.success, true);

    // obtain token directly from service so we can perform reset
    const resetToken = await EmailUserAuthService.requestPasswordReset(email, "5.6.7.8", "api-agent");
    assert.ok(resetToken);

    // decode token to check ip/ua
    const jwt = require("jsonwebtoken");
    const decoded: any = jwt.verify(resetToken, process.env.JWT_SECRET, { algorithms: ["HS256"] });
    assert.strictEqual(decoded.ip, "5.6.7.8");
    assert.strictEqual(decoded.userAgent, "api-agent");

    const { res: resetRes, json: resetJson } = await apiFetch(baseUrl, "/auth/email/reset/complete", {
      method: "POST",
      body: { resetToken, newPassword: "newpass" },
    });

    console.log("Reset complete response:", resetRes.status, resetJson);

    assert.strictEqual(resetRes.status, 200);
    assert.strictEqual(resetJson.success, true);

    // verify login works with new password
    const { res: loginRes, json: loginJson } = await apiFetch(baseUrl, "/auth/email/login", {
      method: "POST",
      body: { email, password: "newpass" },
    });
    assert.strictEqual(loginRes.status, 200);
    assert.strictEqual(loginJson.success, true);

    // now exercise the block endpoint
    // login to get token
    const tokenData = loginJson.token;
    const { res: blockRes, json: blockJson } = await apiFetch(baseUrl, "/auth/email/reset/block", {
      method: "POST",
      token: tokenData,
      body: { days: 1 },
    });
    assert.strictEqual(blockRes.status, 200);
    assert.strictEqual(blockJson.success, true);
    assert.ok(blockJson.blockedUntil, "response should include blockedUntil");

    // subsequent request-reset should silently fail (no token)
    const token2 = await EmailUserAuthService.requestPasswordReset(email);
    assert.strictEqual(token2, null);
  });

  it("get current user (happy path)", async () => {
    const user = await createTestUser("current@test.com");

    const { res, json } = await apiFetch(baseUrl, "/user", {
      token: user.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.user.id, user.id);
  });

  it("get user profile (happy path)", async () => {
    const user1 = await createTestUser("profile@test.com");
    const user2 = await createTestUser("other@test.com");

    const { res, json } = await apiFetch(baseUrl, `/user/${user1.guid}/profile`, {
      token: user2.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.profile.user.id, user1.id);
    assert.ok(json.profile.user.username);
    assert.strictEqual(json.profile.user.email, undefined, "should not expose email");
  });

  it("update user profile (happy path)", async () => {
    const user = await createTestUser("update@test.com");

    const { res, json } = await apiFetch(baseUrl, "/user", {
      method: "PATCH",
      token: user.token,
      body: {
        username: "newusername",
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.user.username, "newusername");
  });

  it("persists a trimmed username for the signed-in account without changing another user", async () => {
    const owner = await createTestUser("rename-self@test.com");
    const other = await createTestUser("rename-other@test.com");
    const { res, json } = await apiFetch(baseUrl, "/user", {
      method: "PATCH",
      token: owner.token,
      body: { username: "  new-account-name  " },
    });
    assert.equal(res.status, 200);
    assert.equal(json.user.username, "new-account-name");
    const saved = await apiFetch(baseUrl, "/user", { token: owner.token });
    assert.equal(saved.json.user.username, "new-account-name");
    const unchanged = await apiFetch(baseUrl, "/user", { token: other.token });
    assert.equal(unchanged.json.user.username, other.username);
  });

  it("rejects oversized and control-character usernames before saving any profile fields", async () => {
    const owner = await createTestUser("rename-invalid@test.com");
    for (const username of ["x".repeat(256), "bad\u0000name", "bad\nname"]) {
      const { res, json } = await apiFetch(baseUrl, "/user", {
        method: "PATCH",
        token: owner.token,
        body: { username, displayName: "Should not be saved" },
      });
      assert.equal(res.status, 400);
      assert.equal(json.error.code, "invalid_parameters");
    }
    const saved = await apiFetch(baseUrl, "/user", { token: owner.token });
    assert.equal(saved.json.user.username, owner.username);
    assert.equal(saved.json.user.displayName, null);
  });

  it("update user profile with uploaded media ids", async () => {
    const user = await createTestUser("update-media@test.com");

    const { json: iconUploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "user_icon",
        file: TINY_PNG_DATA_URL,
        filename: "icon.png",
      },
    });

    const { json: bannerUploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "user_banner",
        file: TINY_PNG_DATA_URL,
        filename: "banner.png",
      },
    });

    const { res, json } = await apiFetch(baseUrl, "/user", {
      method: "PATCH",
      token: user.token,
      body: {
        icon: iconUploadJson.media.id,
        banner: bannerUploadJson.media.id,
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.user.icon.url, iconUploadJson.media.url);
    assert.strictEqual(json.user.banner.url, bannerUploadJson.media.url);

    // Someone else looking them up gets the pictures too. That answer used to
    // say they had neither, and a client keeps the newest answer it was given.
    const viewer = await createTestUser("update-media-viewer@test.com");
    const seen = await apiFetch(baseUrl, `/user/${user.guid}/profile`, { token: viewer.token });
    assert.strictEqual(seen.res.status, 200);
    assert.strictEqual(seen.json.profile.user.icon.url, iconUploadJson.media.url);
    assert.strictEqual(seen.json.profile.user.banner.url, bannerUploadJson.media.url);
  });

  it("rejects mismatched media type when updating user profile", async () => {
    const user = await createTestUser("update-media-invalid@test.com");

    const { json: attachmentUploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user.token,
      body: {
        mediaType: "message_attachment",
        file: "data:text/plain;base64,SGVsbG8gd29ybGQ=",
        filename: "notes.txt",
      },
    });

    const { res, json } = await apiFetch(baseUrl, "/user", {
      method: "PATCH",
      token: user.token,
      body: {
        icon: attachmentUploadJson.media.id,
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("update with invalid username (should fail)", async () => {
    const user = await createTestUser("invalid@test.com");

    const { res, json } = await apiFetch(baseUrl, "/user", {
      method: "PATCH",
      token: user.token,
      body: { username: "" },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "username_required");
  });

  it("update with no fields (should fail)", async () => {
    const user = await createTestUser("nofields@test.com");

    const { res, json } = await apiFetch(baseUrl, "/user", {
      method: "PATCH",
      token: user.token,
      body: {},
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("delete account (happy path)", async () => {
    const user = await createTestUser("delete@test.com");

    const { res, json } = await apiFetch(baseUrl, "/user", {
      method: "DELETE",
      token: user.token,
      body: { currentPassword: "password" },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);

    // verify user can't access anymore
    const { res: accessRes } = await apiFetch(baseUrl, "/user", {
      token: user.token,
    });
    assert.strictEqual(accessRes.status, 401);
  });

  it("delete account needs the current password for an email sign-in", async () => {
    const user = await createTestUser("delete-password@test.com");

    const missing = await apiFetch(baseUrl, "/user", { method: "DELETE", token: user.token });
    assert.strictEqual(missing.res.status, 400);
    assert.strictEqual(missing.json.error.code, "invalid_parameters");

    const wrong = await apiFetch(baseUrl, "/user", {
      method: "DELETE",
      token: user.token,
      body: { currentPassword: "not-the-password" },
    });
    assert.strictEqual(wrong.res.status, 401);
    assert.strictEqual(wrong.json.error.code, "unauthorized");

    // refused attempts leave the account and its session working
    const { res: stillSignedIn } = await apiFetch(baseUrl, "/user", { token: user.token });
    assert.strictEqual(stillSignedIn.status, 200);
  });

  it("delete account refuses while the account owns a server", async () => {
    const user = await createTestUser("delete-owner@test.com");
    await ServerService.create({ name: "Owned", createdBy: user.id });

    const { res, json } = await apiFetch(baseUrl, "/user", {
      method: "DELETE",
      token: user.token,
      body: { currentPassword: "password" },
    });
    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
    assert.match(json.error.message, /Transfer ownership/);

    const { res: stillSignedIn } = await apiFetch(baseUrl, "/user", { token: user.token });
    assert.strictEqual(stillSignedIn.status, 200);
  });

  it("delete account without a password for an OAuth-only account", async () => {
    // no email sign-in, so there is no password to confirm: the session alone deletes it
    const auth = await UserService.createLocalUser("oauthonly", { instanceRole: "USER" });
    const token = await generateTestToken(auth.id);

    const { res, json } = await apiFetch(baseUrl, "/user", { method: "DELETE", token });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.equal(await UserService.getUserById(auth.id).catch(() => null), null);
  });

  it("search users (happy path)", async () => {
    const user1 = await createTestUser("test-test1@test.com");
    const user2 = await createTestUser("test-test2@test.com");
    const searcher = await createTestUser("searcher@test.com");
    await UserService.updateUser(user1.id, { searchVisibility: "everyone" });
    await UserService.updateUser(user2.id, { searchVisibility: "everyone" });

    // search for partial username
    const searchTerm = "test";
    const { res, json } = await apiFetch(baseUrl, `/user/search?q=${encodeURIComponent(searchTerm)}`, {
      token: searcher.token,
    });

    console.log("Search results:", json.users);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(Array.isArray(json.users));
    assert.ok(json.users.length == 2, "should find both users with partial search");

    // non-friends only see username and suffix
    assert.ok(json.users.some((u: any) => u.username === user1.username));
    assert.ok(json.users.some((u: any) => u.username === user2.username));

    // ensure doe snto have activeStatus, statusMessage, statusEmoji
    json.users.forEach((u: any) => {
      assert.strictEqual(u.activeStatus, undefined, "non-friend should not see activeStatus in search");
      assert.strictEqual(u.statusMessage, undefined, "non-friend should not see statusMessage in search");
      assert.strictEqual(u.statusEmoji, undefined, "non-friend should not see statusEmoji in search");
    });
  });

  it("search users without query (should fail)", async () => {
    const user = await createTestUser("searchfail@test.com");

    const { res, json } = await apiFetch(baseUrl, "/user/search", {
      token: user.token,
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "search_query_required");
  });

  it("search users without auth (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/user/search?q=test");

    assert.strictEqual(res.status, 401);
    assert.strictEqual(json.error.code, "unauthorized");
  });

  it("update user preferences (happy path)", async () => {
    const user = await createTestUser("preferences@test.com");

    const { res, json } = await apiFetch(baseUrl, "/user/preferences", {
      method: "PATCH",
      token: user.token,
      body: {
        preferences: {
          theme: "dark",
          hideLeftSidebar: true,
          hideRightSidebar: false,
          disableAnimation: false,
          customTheme: null,
        },
      },
    });

    console.log("Update preferences response:", json);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.preferences);
  });

  it("update preferences with invalid data (should fail)", async () => {
    const user = await createTestUser("badprefs@test.com");

    const { res, json } = await apiFetch(baseUrl, "/user/preferences", {
      method: "PATCH",
      token: user.token,
      body: { preferences: "not an object" },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_preferences");
  });

  it("entrance sounds are saved as sound IDs by server ID, and nothing else is accepted", async () => {
    const user = await createTestUser("entrance@test.com");
    const save = (entranceSounds: unknown) =>
      apiFetch(baseUrl, "/user/preferences", {
        method: "PATCH",
        token: user.token,
        body: { preferences: { entranceSounds } },
      });

    const saved = await save({ "12": 3, "40": 7 });
    assert.strictEqual(saved.res.status, 200);
    assert.deepStrictEqual(saved.json.preferences.entranceSounds, { "12": 3, "40": 7 });

    const tooMany = Object.fromEntries(Array.from({ length: MAX_ENTRANCE_SOUNDS + 1 }, (_, index) => [index + 1, 1]));
    for (const invalid of [[3], "3", { general: 3 }, { "0": 3 }, { "12": "3" }, { "12": 0 }, { "12": 1.5 }, tooMany]) {
      const { res, json } = await save(invalid);
      assert.strictEqual(res.status, 400, JSON.stringify(invalid).slice(0, 40));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
  });

  it("hotkeys are saved as a key or mouse button for each call control, and nothing else is accepted", async () => {
    const user = await createTestUser("hotkeys@test.com");
    const save = (hotkeys: unknown) =>
      apiFetch(baseUrl, "/user/preferences", {
        method: "PATCH",
        token: user.token,
        body: { preferences: { hotkeys } },
      });

    const hotkeys = {
      toggleMute: { kind: "key", code: "KeyM", ctrl: true, shift: true, label: "Ctrl + Shift + M" },
      leaveCall: { kind: "mouse", button: 4, label: "Mouse 5" },
    };
    const saved = await save(hotkeys);
    assert.strictEqual(saved.res.status, 200);
    assert.deepStrictEqual(saved.json.preferences.hotkeys, hotkeys);
    // clearing every binding is an empty set of them
    assert.deepStrictEqual((await save({})).json.preferences.hotkeys, {});

    const key = hotkeys.toggleMute;
    for (const invalid of [
      null,
      [key],
      "KeyM",
      { launchMissiles: key },
      { toggleMute: null },
      { toggleMute: { ...key, code: "ControlLeft" } },
      { toggleMute: { ...key, code: "Escape" } },
      { toggleMute: { ...key, code: "K".repeat(40) } },
      { toggleMute: { ...key, ctrl: "yes" } },
      { toggleMute: { ...key, label: "" } },
      { toggleMute: { kind: "mouse", button: 0, label: "Left Click" } },
      { toggleMute: { kind: "mouse", button: 2, label: "Right Click" } },
    ]) {
      const { res, json } = await save(invalid);
      assert.strictEqual(res.status, 400, JSON.stringify(invalid).slice(0, 60));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
  });

  it("colour CSS is saved as text up to its length limit, and nothing else is accepted", async () => {
    const user = await createTestUser("colorcss@test.com");
    const save = (colorCss: unknown) =>
      apiFetch(baseUrl, "/user/preferences", {
        method: "PATCH",
        token: user.token,
        body: { preferences: { colorCss } },
      });

    const css = ":root { --primary: #ff6ad5; }";
    const saved = await save(css);
    assert.strictEqual(saved.res.status, 200);
    assert.strictEqual(saved.json.preferences.colorCss, css);
    assert.strictEqual((await save("a".repeat(MAX_COLOR_CSS_LENGTH))).res.status, 200);

    for (const invalid of [null, 3, ["a"], { css }, "a".repeat(MAX_COLOR_CSS_LENGTH + 1)]) {
      const { res, json } = await save(invalid);
      assert.strictEqual(res.status, 400, JSON.stringify(invalid).slice(0, 40));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
  });

  it("a colour theme is one of the named themes, hidden ones included, and nothing else is accepted", async () => {
    const user = await createTestUser("colortheme@test.com");
    const save = (preferences: Record<string, unknown>) =>
      apiFetch(baseUrl, "/user/preferences", { method: "PATCH", token: user.token, body: { preferences } });

    // a hidden theme saves before it is found, so the game never costs anyone their theme
    for (const colorTheme of COLOR_THEMES) {
      const saved = await save({ colorTheme });
      assert.strictEqual(saved.res.status, 200);
      assert.strictEqual(saved.json.preferences.colorTheme, colorTheme);
    }
    const unlocked = await save({ colorTheme: "rainbow", colorThemesUnlocked: true });
    assert.strictEqual(unlocked.res.status, 200);
    assert.strictEqual(unlocked.json.preferences.colorThemesUnlocked, true);

    for (const invalid of [
      { colorTheme: "fusion" },
      { colorTheme: "Coral" },
      { colorTheme: "" },
      { colorTheme: null },
      { colorTheme: ["coral"] },
      { colorThemesUnlocked: "yes" },
      { colorThemesUnlocked: 1 },
    ]) {
      const { res, json } = await save(invalid);
      assert.strictEqual(res.status, 400, JSON.stringify(invalid));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
  });

  it("emoji usage is saved as counts and times by emoji, and nothing else is accepted", async () => {
    const user = await createTestUser("emojiusage@test.com");
    const save = (emojiUsage: unknown) =>
      apiFetch(baseUrl, "/user/preferences", {
        method: "PATCH",
        token: user.token,
        body: { preferences: { emojiUsage } },
      });

    const usage = { "👍": { count: 4, lastUsedAt: 1_759_000_000_000 }, "custom:12": { count: 1, lastUsedAt: 1 } };
    const saved = await save(usage);
    assert.strictEqual(saved.res.status, 200);
    assert.deepStrictEqual(saved.json.preferences.emojiUsage, usage);

    const entry = { count: 1, lastUsedAt: 1 };
    const tooMany = Object.fromEntries(Array.from({ length: MAX_EMOJI_USAGE_ENTRIES + 1 }, (_, i) => [`e${i}`, entry]));
    for (const invalid of [
      ["👍"],
      "👍",
      { "👍": 3 },
      { "👍": { count: 0, lastUsedAt: 1 } },
      { "👍": { count: 1.5, lastUsedAt: 1 } },
      { "👍": { count: 1 } },
      { "👍": { count: "1", lastUsedAt: 1 } },
      { "": entry },
      { ["x".repeat(MAX_EMOJI_USAGE_KEY_LENGTH + 1)]: entry },
      tooMany,
    ]) {
      const { res, json } = await save(invalid);
      assert.strictEqual(res.status, 400, JSON.stringify(invalid).slice(0, 40));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
  });

  it("pinned reactions are a short list of different emoji in order, and nothing else is accepted", async () => {
    const user = await createTestUser("pinnedreactions@test.com");
    const save = (pinnedReactions: unknown) =>
      apiFetch(baseUrl, "/user/preferences", {
        method: "PATCH",
        token: user.token,
        body: { preferences: { pinnedReactions } },
      });

    const pinned = ["🔥", "custom:12", "👍🏽"];
    const saved = await save(pinned);
    assert.strictEqual(saved.res.status, 200);
    assert.deepStrictEqual(saved.json.preferences.pinnedReactions, pinned);
    // clearing them is an empty list
    assert.deepStrictEqual((await save([])).json.preferences.pinnedReactions, []);

    for (const invalid of [
      "👍",
      { 0: "👍" },
      ["👍", "👍"],
      [""],
      [12],
      ["x".repeat(MAX_EMOJI_USAGE_KEY_LENGTH + 1)],
      Array.from({ length: MAX_PINNED_REACTIONS + 1 }, (_, i) => `e${i}`),
    ]) {
      const { res, json } = await save(invalid);
      assert.strictEqual(res.status, 400, JSON.stringify(invalid).slice(0, 40));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
  });

  it("spellcheck is a switch with a choice of English dictionaries, and nothing else is accepted", async () => {
    const user = await createTestUser("spellcheck@test.com");
    const save = (preferences: Record<string, unknown>) =>
      apiFetch(baseUrl, "/user/preferences", { method: "PATCH", token: user.token, body: { preferences } });

    for (const spellcheckLanguage of SPELLCHECK_LANGUAGES) {
      const saved = await save({ spellcheck: false, spellcheckLanguage });
      assert.strictEqual(saved.res.status, 200);
      assert.strictEqual(saved.json.preferences.spellcheck, false);
      assert.strictEqual(saved.json.preferences.spellcheckLanguage, spellcheckLanguage);
    }

    for (const invalid of [
      { spellcheck: "on" },
      { spellcheck: 1 },
      { spellcheckLanguage: "fr-FR" },
      { spellcheckLanguage: "en" },
      { spellcheckLanguage: null },
    ]) {
      const { res, json } = await save(invalid);
      assert.strictEqual(res.status, 400, JSON.stringify(invalid));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
  });

  it("glass transparency is saved as a percentage, and nothing else is accepted", async () => {
    const user = await createTestUser("glass@test.com");
    const save = (glassTransparency: unknown) =>
      apiFetch(baseUrl, "/user/preferences", {
        method: "PATCH",
        token: user.token,
        body: { preferences: { glassTransparency } },
      });

    for (const valid of [0, 37.5, 100]) {
      const saved = await save(valid);
      assert.strictEqual(saved.res.status, 200);
      assert.strictEqual(saved.json.preferences.glassTransparency, valid);
    }

    for (const invalid of [null, "50", -1, 101, true, [50]]) {
      const { res, json } = await save(invalid);
      assert.strictEqual(res.status, 400, JSON.stringify(invalid));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
  });

  it("favourite servers are saved in order, and malformed lists are refused", async () => {
    const user = await createTestUser("favourites@test.com");
    const save = (ids: unknown) =>
      apiFetch(baseUrl, "/user/preferences", {
        method: "PATCH",
        token: user.token,
        body: { preferences: { pinnedServerIds: ids } },
      });

    const saved = await save([3, 1]);
    assert.strictEqual(saved.res.status, 200);
    assert.deepStrictEqual(saved.json.preferences.pinnedServerIds, [3, 1]);
    for (const value of [null, "1", [1, 1], [0], [-1], [1.5], ["1"], [{}]]) {
      assert.strictEqual((await save(value)).res.status, 400, JSON.stringify(value));
    }
    const current = await apiFetch(baseUrl, "/user", { token: user.token });
    assert.deepStrictEqual(current.json.user.preferences.pinnedServerIds, [3, 1]);
  });

  it("emoji pack order and expanded sections are saved by pack ID, and malformed values are refused", async () => {
    const user = await createTestUser("emojipacks@test.com");
    const save = (preferences: Record<string, unknown>) =>
      apiFetch(baseUrl, "/user/preferences", {
        method: "PATCH",
        token: user.token,
        body: { preferences },
      });

    const order = ["pepe", STANDARD_EMOJI_PACK_ID, "cats"];
    const expanded = { pepe: true, [STANDARD_EMOJI_PACK_ID]: false };
    const saved = await save({ emojiPackOrder: order, emojiPackExpanded: expanded });
    assert.strictEqual(saved.res.status, 200);
    assert.deepStrictEqual(saved.json.preferences.emojiPackOrder, order);
    assert.deepStrictEqual(saved.json.preferences.emojiPackExpanded, expanded);

    const tooMany = Array.from({ length: MAX_EMOJI_PACK_PREFERENCES + 1 }, (_, index) => `pack-${index}`);
    for (const emojiPackOrder of [null, "pepe", ["pepe", "pepe"], [""], [3], ["a".repeat(65)], tooMany]) {
      const { res, json } = await save({ emojiPackOrder });
      assert.strictEqual(res.status, 400, JSON.stringify(emojiPackOrder).slice(0, 40));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
    const tooManyExpanded = Object.fromEntries(tooMany.map((id) => [id, true]));
    for (const emojiPackExpanded of [null, ["pepe"], { pepe: "yes" }, { pepe: 1 }, { "": true }, tooManyExpanded]) {
      const { res, json } = await save({ emojiPackExpanded });
      assert.strictEqual(res.status, 400, JSON.stringify(emojiPackExpanded).slice(0, 40));
      assert.strictEqual(json.error.code, "invalid_preferences");
    }
  });

  it("update preferences without auth (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/user/preferences", {
      method: "PATCH",
      body: { preferences: { theme: "dark" } },
    });

    assert.strictEqual(res.status, 401);
    assert.strictEqual(json.error.code, "unauthorized");
  });

  it("get private channels (happy path)", async () => {
    const user = await createTestUser("privateuser1@test.com");

    const { res, json } = await apiFetch(baseUrl, "/channel/private", {
      token: user.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(Array.isArray(json.channels));
  });

  it("create private channel with a friend by GUID (happy path)", async () => {
    const user1 = await createTestUser("privatecreate1@test.com");
    const user2 = await createTestUser("privatecreate2@test.com");
    await befriend(user1.id, user2.id);

    const { res, json } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: { userGuids: [user2.guid] },
    });

    console.log("Create private channel response:", json);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.channel);
    assert.strictEqual(json.channel.type, "PRIVATE");
    assert.strictEqual(json.channel.serverId, null);
  });

  it("create private channel returns existing (no duplicate)", async () => {
    const user1 = await createTestUser("privatedupe1@test.com");
    const user2 = await createTestUser("privatedupe2@test.com");
    await befriend(user1.id, user2.id);

    // create private channel first time
    const { json: json1 } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: { userGuids: [user2.guid] },
    });
    const channelId1 = json1.channel.id;

    // create private channel second time - should return same channel
    const { res: res2, json: json2 } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: { userGuids: [user2.guid] },
    });

    assert.strictEqual(res2.status, 200);
    assert.strictEqual(json2.channel.id, channelId1);
  });

  it("create private channel with self (should fail)", async () => {
    const user = await createTestUser("privateself@test.com");

    const { res, json } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user.token,
      body: { userGuids: [user.guid] },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "cannot_create_private_channel_with_yourself");
  });

  it('a conversation with someone who isn\'t a friend follows their "Who can message me"', async () => {
    const user1 = await createTestUser("privatestranger1@test.com");
    const user2 = await createTestUser("privatestranger2@test.com");
    const start = () =>
      apiFetch(baseUrl, "/channel/private", { method: "POST", token: user1.token, body: { userGuids: [user2.guid] } });

    const refused = await start();
    assert.strictEqual(refused.res.status, 403);
    assert.strictEqual(refused.json.error.code, "messaging_not_allowed");

    const changed = await apiFetch(baseUrl, "/user", {
      method: "PATCH",
      token: user2.token,
      body: { messagePolicy: "everyone" },
    });
    assert.strictEqual(changed.json.user.messagePolicy, "everyone");
    assert.strictEqual((await start()).res.status, 200);

    // a local id names nobody
    const byId = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: { userGuids: [user2.id] },
    });
    assert.strictEqual(byId.res.status, 404);
  });

  it("create private channel without userGuids (should fail)", async () => {
    const user = await createTestUser("privatenoparam@test.com");

    const { res, json } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user.token,
      body: {},
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_user_id");
  });

  it("create group private channel with multiple users (happy path)", async () => {
    const user1 = await createTestUser("groupchat1@test.com");
    const user2 = await createTestUser("groupchat2@test.com");
    const user3 = await createTestUser("groupchat3@test.com");

    // user1 must be friends with user2 and user3 before creating group chat
    await befriend(user1.id, user2.id);
    await befriend(user1.id, user3.id);

    // now create group chat
    const { res, json } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: { userGuids: [user2.guid, user3.guid] },
    });

    console.log("Create group private channel response:", res.status, json);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.channel);
    assert.strictEqual(json.channel.type, "PRIVATE");
    assert.strictEqual(json.channel.serverId, null);
  });

  it("user registration creates user with correct data", async () => {
    const email = "newuser@example.org";
    const password = "testpass123";

    const { res, json } = await apiFetch(baseUrl, "/auth/email/register", {
      method: "POST",
      body: { email, password },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.ok(json.user.id, "user should be returned with id");
    assert.strictEqual(json.user.username, "newuser", "username should be email prefix");
    assert.ok(json.user.guid, "user should have a guid");
  });

  it("user registration succeeds when no default server configured", async () => {
    // register a new user via API - if no default server is configured, should not error
    const email = `nodefault${Date.now()}@example.org`;
    const { res: registerRes, json: registerJson } = await apiFetch(baseUrl, "/auth/email/register", {
      method: "POST",
      body: { email, password: "testpass" },
    });

    assert.strictEqual(registerRes.status, 200);
    assert.strictEqual(registerJson.success, true);
    assert.ok(registerJson.user.id, "user should be returned with id");

    // verify user was created via GET /user API endpoint
    const { res: getUserRes, json: getUserJson } = await apiFetch(baseUrl, "/user", {
      token: registerJson.token,
    });

    assert.strictEqual(getUserRes.status, 200);
    assert.strictEqual(getUserJson.success, true);
    assert.strictEqual(getUserJson.user.id, registerJson.user.id);
  });

  it("change password (happy path)", async () => {
    const user = await createTestUser("changepass@test.com", "oldpassword");

    const { res, json } = await apiFetch(baseUrl, "/auth/email/password", {
      method: "POST",
      token: user.token,
      body: {
        currentPassword: "oldpassword",
        newPassword: "newpassword123",
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);
    assert.strictEqual(json.userId, user.id);

    // verify login works with new password
    const { res: loginRes, json: loginJson } = await apiFetch(baseUrl, "/auth/email/login", {
      method: "POST",
      body: { email: "changepass@test.com", password: "newpassword123" },
    });

    assert.strictEqual(loginRes.status, 200);
    assert.strictEqual(loginJson.success, true);
  });

  it("change password with wrong current password (should fail)", async () => {
    const user = await createTestUser("wrongcurrent@test.com", "correctpassword");

    const { res, json } = await apiFetch(baseUrl, "/auth/email/password", {
      method: "POST",
      token: user.token,
      body: {
        currentPassword: "wrongpassword",
        newPassword: "newpassword123",
      },
    });

    assert.strictEqual(res.status, 401);
    assert.strictEqual(json.error.code, "unauthorized");
  });

  it("change password without currentPassword (should fail)", async () => {
    const user = await createTestUser("nomissing@test.com");

    const { res, json } = await apiFetch(baseUrl, "/auth/email/password", {
      method: "POST",
      token: user.token,
      body: {
        newPassword: "newpassword123",
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("change password without newPassword (should fail)", async () => {
    const user = await createTestUser("nomissingnew@test.com", "currentpass");

    const { res, json } = await apiFetch(baseUrl, "/auth/email/password", {
      method: "POST",
      token: user.token,
      body: {
        currentPassword: "currentpass",
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("change password without auth (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/auth/email/password", {
      method: "POST",
      body: {
        currentPassword: "anypass",
        newPassword: "newpass",
      },
    });

    assert.strictEqual(res.status, 401);
    assert.strictEqual(json.error.code, "unauthorized");
  });
});
