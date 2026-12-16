import { describe, it, before, after, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import database from "../../models";
import ConfigLibrary from "../../src/lib/config";
import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";
import sharp from "sharp";
import { TINY_PNG_DATA_URL, makeImage, uploadBinary } from "../images";

let httpServer: http.Server;
let baseUrl: string;
let user1: { id: number; guid: string; username: string; token: string };
let user2: { id: number; guid: string; username: string; token: string };

describe("server api", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    // Clear database and recreate fresh users for each test
    // await database.sequelize.truncate({ cascade: true, restartIdentity: true });
    user1 = await createTestUser("server1@test.com");
    user2 = await createTestUser("server2@test.com");
  });

  after(() => {
    httpServer.close();
  });

  it("create server (happy path)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "test server", description: "a test server", color: "#5865f2" },
    });

    assert.strictEqual(res.status, 200);
    assert.ok(json.server);
    assert.strictEqual(json.server.name, "test server");
    assert.strictEqual(json.server.color, "#5865f2");
    assert.strictEqual(json.server.createdBy, user1.id);
  });

  it("create server is limited to instance staff when users cannot create servers", async () => {
    const originalGetServerConfig = ConfigLibrary.getServerConfig;
    try {
      (ConfigLibrary as any).getServerConfig = () => ({ joinDefaultServer: false, usersCanCreateServers: false });

      const refused = await apiFetch(baseUrl, "/server", {
        method: "POST",
        token: user1.token,
        body: { name: "not allowed" },
      });
      assert.strictEqual(refused.res.status, 403);
      assert.strictEqual(refused.json.error.code, "insufficient_permissions");
      assert.strictEqual(await database.Server.count({ where: { name: "not allowed" } }), 0);

      for (const instanceRole of ["MOD", "ADMIN"]) {
        await database.User.update({ instanceRole }, { where: { id: user2.id } });
        const { res, json } = await apiFetch(baseUrl, "/server", {
          method: "POST",
          token: user2.token,
          body: { name: `${instanceRole} server` },
        });
        assert.strictEqual(res.status, 200, instanceRole);
        assert.strictEqual(json.server.createdBy, user2.id);
      }
    } finally {
      (ConfigLibrary as any).getServerConfig = originalGetServerConfig;
    }
  });

  it("create server without auth (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      body: { name: "unauthorized server" },
    });

    assert.strictEqual(res.status, 401);
    assert.strictEqual(json.error.code, "unauthorized");
  });

  it("create server without name (should fail)", async () => {
    const { res, json } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { description: "no name" },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "name_required");
  });

  it("get servers list (happy path)", async () => {
    await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "my server" },
    });

    const { res, json } = await apiFetch(baseUrl, "/server/list", { token: user1.token });

    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(json.servers));
    assert.ok(json.servers.length > 0);
    assert.ok(json.servers.some((s: any) => s.name === "my server"));
  });

  it("get server details (happy path)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "detail server" },
    });
    const serverId = createJson.server.id;

    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}`, { token: user1.token });

    assert.strictEqual(res.status, 200);
    assert.ok(json.server);
    assert.strictEqual(json.server.id, serverId);
    assert.strictEqual(json.server.name, "detail server");
  });

  it("update server details (happy path)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "before update", description: "old description" },
    });
    const serverId = createJson.server.id;

    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}`, {
      method: "PATCH",
      token: user1.token,
      body: {
        name: "after update",
        description: "new description",
        color: "#112233",
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.server.name, "after update");
    assert.strictEqual(json.server.description, "new description");
    assert.strictEqual(json.server.color, "#112233");

    const { json: getJson } = await apiFetch(baseUrl, `/server/${serverId}`, {
      token: user1.token,
    });
    assert.strictEqual(getJson.server.name, "after update");
    assert.strictEqual(getJson.server.description, "new description");
    assert.strictEqual(getJson.server.color, "#112233");
  });

  it("update server media with uploaded media ids", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "media server" },
    });
    const serverId = createJson.server.id;

    const { res: iconUploadRes, json: iconUploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user1.token,
      body: {
        mediaType: "server_icon",
        file: TINY_PNG_DATA_URL,
        filename: "icon.png",
      },
    });

    assert.equal(iconUploadRes.status, 200, JSON.stringify(iconUploadJson));

    const { res: bannerUploadRes, json: bannerUploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user1.token,
      body: {
        mediaType: "server_banner",
        file: TINY_PNG_DATA_URL,
        filename: "banner.png",
      },
    });
    assert.equal(bannerUploadRes.status, 200, JSON.stringify(bannerUploadJson));

    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}`, {
      method: "PATCH",
      token: user1.token,
      body: {
        icon: iconUploadJson.media.id,
        banner: bannerUploadJson.media.id,
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.server.icon.url, iconUploadJson.media.url);
    assert.strictEqual(json.server.banner.url, bannerUploadJson.media.url);
  });

  it("checks a server icon by its content and cleans it, as a profile picture is", async () => {
    // An icon used to be stored exactly as it was sent: any bytes named .png,
    // and a phone's photo with where it was taken still inside.
    const fake = await uploadBinary(
      baseUrl,
      user1.token,
      "server_icon",
      "icon.png",
      Buffer.from("<script>alert(1)</script>"),
    );
    assert.equal(fake.status, 400);
    assert.match(fake.json.error.message, /isn't a picture/);

    const photo = await makeImage({ width: 2000, height: 1500, format: "jpeg", exif: "gps-home-address" });
    assert.ok(photo.includes("gps-home-address"));
    const upload = await uploadBinary(baseUrl, user1.token, "server_icon", "photo.jpg", photo, "image/jpeg");
    assert.equal(upload.status, 200, JSON.stringify(upload.json));
    const { json: created } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "cleaned icon server" },
    });
    const saved = await apiFetch(baseUrl, `/server/${created.server.id}`, {
      method: "PATCH",
      token: user1.token,
      body: { icon: upload.json.media.id },
    });
    assert.equal(saved.res.status, 200, JSON.stringify(saved.json));

    const served = Buffer.from(
      await (await fetch(baseUrl.replace("/api/v1", "") + saved.json.server.icon.url)).arrayBuffer(),
    );
    assert.ok(!served.includes("gps-home-address"));
    const metadata = await sharp(served).metadata();
    assert.deepEqual([metadata.format, metadata.width, metadata.height, metadata.exif], ["jpeg", 1024, 768, undefined]);
  });

  it("rejects server media owned by another user", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "media ownership server" },
    });
    const serverId = createJson.server.id;

    const { json: iconUploadJson } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: user2.token,
      body: {
        mediaType: "server_icon",
        file: TINY_PNG_DATA_URL,
        filename: "icon.png",
      },
    });

    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}`, {
      method: "PATCH",
      token: user1.token,
      body: {
        icon: iconUploadJson.media.id,
      },
    });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "invalid_parameters");
  });

  it("get server details as non-member (should fail)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "private server" },
    });
    const serverId = createJson.server.id;

    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}`, { token: user2.token });

    console.log("Non-member access response", res.status, json);

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
  });

  it("get server channels (happy path)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "channel test server" },
    });
    const serverId = createJson.server.id;

    const { res, json } = await apiFetch(baseUrl, `/channel/server/${serverId}`, { token: user1.token });

    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(json.channels));
    assert.ok(json.channels.length > 0);
    assert.ok(json.channels.some((c: any) => c.name === "general"));
  });

  it("leave server (happy path)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "leave test server" },
    });
    const serverId = createJson.server.id;

    // add user2 as member via invite
    await joinServer(baseUrl, serverId, user1.token, user2.token);

    // user2 leaves
    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}/leave`, {
      method: "DELETE",
      token: user2.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);

    // verify user2 can't access server anymore
    const { res: accessRes } = await apiFetch(baseUrl, `/server/${serverId}`, { token: user2.token });
    assert.strictEqual(accessRes.status, 403);
  });

  it("kick server member (happy path)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "kick test server" },
    });
    const serverId = createJson.server.id;

    await joinServer(baseUrl, serverId, user1.token, user2.token);

    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}/members/${user2.guid}`, {
      method: "DELETE",
      token: user1.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);

    const { res: accessRes } = await apiFetch(baseUrl, `/server/${serverId}`, { token: user2.token });
    assert.strictEqual(accessRes.status, 403);
  });

  it("member without manage_members cannot kick another member", async () => {
    const user3 = await createTestUser("server-kick-third@test.com");

    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "kick permission server" },
    });
    const serverId = createJson.server.id;

    await joinServer(baseUrl, serverId, user1.token, user2.token);
    await joinServer(baseUrl, serverId, user1.token, user3.token);

    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}/members/${user3.guid}`, {
      method: "DELETE",
      token: user2.token,
    });

    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error.code, "insufficient_permissions");
  });

  it("owner cannot leave (should fail)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "owner leave test" },
    });

    console.log("Created server for owner leave test:", createJson);

    const serverId = createJson.server.id;

    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}/leave`, {
      method: "DELETE",
      token: user1.token,
    });

    console.log("Owner leave response", res.status, json);

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "owner_cannot_leave");
  });

  it("search members (happy path)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "search test server" },
    });
    const serverId = createJson.server.id;

    // add user2 as member via invite
    await joinServer(baseUrl, serverId, user1.token, user2.token);

    const searchTerm = user2.username.substring(0, 5);

    const { res, json } = await apiFetch(
      baseUrl,
      `/server/${serverId}/members/search?q=${encodeURIComponent(searchTerm)}`,
      { token: user1.token },
    );

    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(json.members));
    assert.ok(json.members.length > 0);
    assert.ok(json.members.some((m: any) => m.user.id === user2.id));
  });

  it("search members without query (should fail)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "search fail server" },
    });
    const serverId = createJson.server.id;

    const { res, json } = await apiFetch(baseUrl, `/server/${serverId}/members/search`, { token: user1.token });

    assert.strictEqual(res.status, 400);
    assert.strictEqual(json.error.code, "search_query_required");
  });
});
