import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { IFederatedSoundboard, SocketEventType } from "@refract-chat/sdk";

import database from "../../models";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import SoundboardService from "../../src/services/soundboard";
import SocketService from "../../src/services/socket";
import { FederationRequestError } from "../../src/federation/client";
import FederationServers from "../../src/federation/servers";
import FederationShadows from "../../src/federation/shadows";
import { generateGuid } from "../../src/lib/utils";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import {
  FakeInstance,
  captureFederation,
  enableFederation,
  remoteServerSnapshot,
  resetFederationStubs,
} from "./fixtures";

describe("federation: server soundboards", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let origin: string;
  let remote: FakeInstance;
  let alice: Awaited<ReturnType<typeof createTestUser>>;
  let aliceGuid: string;
  const emitToServer = SocketService.emitToServer;

  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });
  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser("fed-soundboard@test.com");
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
  });
  afterEach(() => {
    resetFederationStubs();
    SocketService.emitToServer = emitToServer;
  });
  after(() => {
    httpServer.close();
  });

  async function localSound(serverId: number, changes = {}) {
    const media = await database.Media.create({
      guid: generateGuid("media"),
      mediaType: "soundboard_sound",
      extension: "wav",
      status: "linked",
      createdBy: alice.id,
    });
    return database.ServerSound.create({
      guid: generateGuid("sound"),
      serverId,
      mediaId: media.id,
      name: "Entrance",
      durationMs: 100,
      volume: 80,
      createdBy: alice.id,
      ...changes,
    });
  }

  async function remoteServer() {
    const snapshot = remoteServerSnapshot(remote.user("bob"), { guid: aliceGuid, username: alice.username });
    await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
    const server = await database.Server.findOne({ where: { guid: snapshot.server.guid } });
    const sounds: IFederatedSoundboard = {
      serverGuid: server.guid,
      version: Date.now(),
      categories: [
        { id: 91, guid: remote.guid("soundcategory"), name: "Greetings" },
        { id: 92, guid: remote.guid("soundcategory"), name: "Empty category" },
      ],
      sounds: [
        {
          id: 731,
          guid: remote.guid("sound"),
          categoryId: 91,
          name: "Remote entrance",
          emoji: "🎵",
          volume: 65,
          durationMs: 300,
          media: {
            guid: remote.guid("media"),
            mediaType: "soundboard_sound",
            extension: "wav",
            fileName: "entrance.wav",
            size: 20,
          },
          createdAt: new Date().toISOString(),
        },
      ],
    };
    return { server, sounds };
  }

  it("offers the host's sounds only to signed members and excludes instance-only sounds", async () => {
    const { server: created } = await ServerService.create({ name: "Sounds", createdBy: alice.id });
    const server = await database.Server.findByPk(created.id);
    const sound = await localSound(server.id);
    const category = await database.ServerSoundCategory.create({
      serverId: server.id,
      guid: generateGuid("soundcategory"),
      name: "Greetings",
    });
    await sound.update({ categoryId: category.id });
    await server.update({ soundboardUncategorizedPosition: 0 });
    await localSound(0, { name: "Instance only" });
    const bob = remote.user("bob");
    const bobId = await FederationShadows.upsertUser(remote.row, bob);
    await ServerMemberService.addMember(server.id, bobId!);
    const outsider = remote.user("outsider");
    await FederationShadows.upsertUser(remote.row, outsider);

    const path = `/servers/${encodeURIComponent(server.guid)}/soundboard`;
    const listed = await remote.send(origin, "GET", path, undefined, { actor: bob.guid });
    assert.equal(listed.res.status, 200, JSON.stringify(listed.json));
    assert.equal(listed.json.serverGuid, server.guid);
    assert.deepEqual(
      listed.json.sounds.map((entry: any) => entry.id),
      [sound.id],
    );
    assert.equal(listed.json.sounds[0].media.mediaType, "soundboard_sound");
    assert.equal(listed.json.sounds[0].categoryId, category.id);
    assert.deepEqual(listed.json.categories, [{ id: category.id, guid: category.guid, name: "Greetings" }]);
    assert.equal(listed.json.uncategorizedPosition, 0);
    assert.equal((await remote.send(origin, "GET", path)).res.status, 403);
    assert.equal((await remote.send(origin, "GET", path, undefined, { actor: outsider.guid })).res.status, 404);
  });

  it("lists a remote board through the user's home API with host sound IDs and same-origin media", async () => {
    const { server, sounds } = await remoteServer();
    sounds.uncategorizedPosition = 0;
    const { requests } = captureFederation(() => sounds);
    const listed = await apiFetch(baseUrl, `/soundboard/server/${server.id}`, { token: alice.token });
    assert.equal(listed.res.status, 200, JSON.stringify(listed.json));
    const sound = listed.json.sounds[0];
    assert.equal(sound.id, 731);
    assert.equal(sound.guid, sounds.sounds[0].guid);
    assert.equal(sound.serverId, server.id);
    assert.equal(sound.serverGuid, server.guid);
    assert.equal(sound.categoryId, 91);
    assert.deepEqual(
      listed.json.categories,
      sounds.categories!.map((category) => ({ ...category, serverId: server.id })),
    );
    assert.equal(listed.json.uncategorizedPosition, 0);
    assert.equal(sound.url, `/api/v1/media/soundboard_sound/${sounds.sounds[0].media.guid}`);
    assert.equal(requests[0].options.actor, aliceGuid);
    assert.equal(requests[0].path, `/servers/${encodeURIComponent(server.guid)}/soundboard`);
    assert.equal(await database.ServerSound.count({ where: { serverId: server.id } }), 0);
    assert.equal(
      (await database.Media.findOne({ where: { guid: sounds.sounds[0].media.guid } })).instanceId,
      remote.row.id,
    );

    const outsider = await createTestUser("fed-board-outsider@test.com");
    assert.equal(
      (await apiFetch(baseUrl, `/soundboard/server/${server.id}`, { token: outsider.token })).res.status,
      403,
    );
    // A change is never made to the copy: it is asked of the server's own instance, whose answer is given.
    const asked = captureFederation(() => {
      throw new FederationRequestError(
        "remote.example",
        403,
        "insufficient_permissions",
        "Not with your roles.",
        false,
      );
    });
    for (const method of ["POST", "PATCH", "DELETE"] as const) {
      const path = `/soundboard/server/${server.id}${method === "POST" ? "" : "/731"}`;
      const body = method === "DELETE" ? undefined : { name: "No local edits" };
      assert.equal((await apiFetch(baseUrl, path, { token: alice.token, method, body })).res.status, 403);
    }
    assert.deepEqual(
      asked.requests.map((request) => [request.path, request.options.body.route, request.options.body.params.soundId]),
      [
        [`/servers/${encodeURIComponent(server.guid)}/manage`, "soundboard.create", undefined],
        [`/servers/${encodeURIComponent(server.guid)}/manage`, "soundboard.update", "731"],
        [`/servers/${encodeURIComponent(server.guid)}/manage`, "soundboard.delete", "731"],
      ],
    );
    assert.equal(await database.ServerSound.count({ where: { serverId: server.id } }), 0);
  });

  it("serves a synced board from here, asking its instance only the first time", async () => {
    const { server, sounds } = await remoteServer();
    const { requests } = captureFederation(() => sounds);
    for (let open = 0; open < 3; open++) {
      const listed = await apiFetch(baseUrl, `/soundboard/server/${server.id}`, { token: alice.token });
      assert.equal(listed.res.status, 200, JSON.stringify(listed.json));
      assert.equal(listed.json.sounds[0].id, 731);
    }
    assert.equal(requests.filter((request) => request.path.endsWith("/soundboard")).length, 1);
  });

  it("keeps its own board's version while it is only read", async () => {
    const { server: created } = await ServerService.create({ name: "Sounds", createdBy: alice.id });
    const server = await database.Server.findByPk(created.id);
    await localSound(server.id);
    const bob = remote.user("bob");
    await ServerMemberService.addMember(server.id, (await FederationShadows.upsertUser(remote.row, bob))!);
    const path = `/servers/${encodeURIComponent(server.guid)}/soundboard`;
    const first = await remote.send(origin, "GET", path, undefined, { actor: bob.guid });
    const second = await remote.send(origin, "GET", path, undefined, { actor: bob.guid });
    assert.equal(second.json.version, first.json.version, "a read is not a change");
  });

  it("rejects a different server's returned soundboard", async () => {
    const { server, sounds } = await remoteServer();
    captureFederation(() => ({ ...sounds, serverGuid: remote.guid("server") }));
    assert.equal((await apiFetch(baseUrl, `/soundboard/server/${server.id}`, { token: alice.token })).res.status, 502);
  });

  it("downloads a remote sound through federation and plays back the same audio bytes from the home API", async () => {
    const { server, sounds } = await remoteServer();
    const audio = Buffer.alloc(46);
    audio.write("RIFF", 0);
    audio.writeUInt32LE(38, 4);
    audio.write("WAVEfmt ", 8);
    audio.writeUInt32LE(16, 16);
    audio.writeUInt16LE(1, 20);
    audio.writeUInt16LE(1, 22);
    audio.writeUInt32LE(8000, 24);
    audio.writeUInt32LE(16000, 28);
    audio.writeUInt16LE(2, 32);
    audio.writeUInt16LE(16, 34);
    audio.write("data", 36);
    audio.writeUInt32LE(2, 40);
    const { requests } = captureFederation((_domain, _method, _path, options) => (options.bytes ? audio : sounds));
    const listed = await apiFetch(baseUrl, `/soundboard/server/${server.id}`, { token: alice.token });
    assert.equal(listed.res.status, 200);
    const path = listed.json.sounds[0].url.replace(/^\/api\/v1/, "");
    for (let open = 0; open < 2; open++) {
      const { res, buffer } = await apiFetch(baseUrl, path);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /^audio\//);
      assert.deepEqual(Buffer.from(buffer), audio);
    }
    assert.equal(requests.filter((request) => request.options.bytes).length, 1, "second playback uses cached bytes");
  });

  it("sends soundboard changes to remote members without leaking instance custom emoji IDs", async () => {
    const { server: created } = await ServerService.create({ name: "Sounds", createdBy: alice.id });
    const bob = remote.user("bob");
    const bobId = await FederationShadows.upsertUser(remote.row, bob);
    await ServerMemberService.addMember(created.id, bobId!);
    const sound = await localSound(created.id, { emoji: "custom:27" });
    const { delivered } = captureFederation();
    await SoundboardService.update(sound, { name: "Changed" }, alice.id);
    const updates = delivered.filter((entry) => entry.activity.type === "server.soundboard.updated");
    assert.equal(updates.length, 1);
    assert.equal(updates[0].domain, remote.domain);
    const payload = updates[0].activity.payload as IFederatedSoundboard;
    assert.equal(payload.sounds[0].name, "Changed");
    assert.equal(payload.sounds[0].emoji, null);
  });

  it("announces incoming lists and deletions using local server IDs, ignoring stale updates and responses", async () => {
    const { server, sounds } = await remoteServer();
    const events: any[] = [];
    SocketService.emitToServer = async (id, event, data) => {
      events.push({ id, event, data });
    };
    assert.equal((await remote.deliver(origin, remote.activity("server.soundboard.updated", sounds))).json.accepted, 1);
    assert.equal(events[0].id, server.id);
    assert.equal(events[0].event, SocketEventType.SOUNDBOARD_UPDATED);
    assert.equal(events[0].data.sounds[0].serverId, server.id);
    assert.equal(events[0].data.sounds[0].categoryId, 91);
    assert.equal(events[0].data.categories[0].serverId, server.id);
    const deleted = { ...sounds, version: sounds.version + 1, sounds: [] };
    await remote.deliver(origin, remote.activity("server.soundboard.updated", deleted));
    await remote.deliver(origin, remote.activity("server.soundboard.updated", sounds));
    assert.equal(events.length, 2);
    assert.deepEqual(events[1].data.sounds, []);
    captureFederation(() => sounds);
    const listed = await apiFetch(baseUrl, `/soundboard/server/${server.id}`, { token: alice.token });
    assert.deepEqual(listed.json.sounds, []);
  });

  it("updates federated category names and keeps sounds when their category is removed", async () => {
    const { server, sounds } = await remoteServer();
    const events: any[] = [];
    SocketService.emitToServer = async (_id, _event, data) => {
      events.push(data);
    };
    await remote.deliver(origin, remote.activity("server.soundboard.updated", sounds));
    const renamed = {
      ...sounds,
      version: sounds.version + 1,
      categories: sounds.categories!.map((category) => ({
        ...category,
        name: category.id === 91 ? "Welcome" : category.name,
      })),
    };
    await remote.deliver(origin, remote.activity("server.soundboard.updated", renamed));
    assert.equal(events.at(-1).categories[0].name, "Welcome");
    const removed = {
      ...renamed,
      version: renamed.version + 1,
      categories: [],
      sounds: renamed.sounds.map((sound) => ({ ...sound, categoryId: null })),
    };
    await remote.deliver(origin, remote.activity("server.soundboard.updated", removed));
    assert.deepEqual(events.at(-1).categories, []);
    assert.equal(events.at(-1).sounds[0].categoryId, null);
    assert.equal(events.at(-1).sounds[0].id, 731);
    captureFederation(() => renamed);
    const listed = await apiFetch(baseUrl, `/soundboard/server/${server.id}`, { token: alice.token });
    assert.deepEqual(listed.json.categories, []);
    assert.equal(listed.json.sounds[0].categoryId, null, "a delayed response cannot restore the deleted category");
  });
});
