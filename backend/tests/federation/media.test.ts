import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";

import { IFederatedMediaRef, IFederatedServerSnapshot, MAX_EMOJI_IMAGE_BYTES, guidInstance } from "@refract-chat/sdk";

import database from "../../models";
import MediaService from "../../src/services/media";
import FederationMedia from "../../src/federation/media";
import FederationServers from "../../src/federation/servers";
import FederationShadows from "../../src/federation/shadows";
import FederationAudience from "../../src/federation/audience";
import ServerInviteService from "../../src/services/serverInvite";
import { addTestMember, apiFetch, createTestServer, createTestUser } from "../helpers";
import { TINY_PNG, makeImage, uploadBinary } from "../images";
import {
  FakeInstance,
  LOCAL,
  captureFederation,
  enableFederation,
  remoteServerSnapshot,
  resetFederationStubs,
  wireMessage,
} from "./fixtures";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("federation: media", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let origin: string;
  let remote: FakeInstance;
  let alice: { id: number; guid: string; username: string; token: string };
  let aliceGuid: string;

  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser(`fed-media-${Date.now()}@test.com`);
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
  });

  afterEach(resetFederationStubs);

  /** A signed fetch of one of our files, as another instance's would be. */
  async function fetchAs(signer: FakeInstance, guid: string) {
    const path = `/federation/v1/media/${encodeURIComponent(guid)}`;
    const res = await fetch(`${origin}${path}`, { headers: signer.headers("GET", path, "") });
    return { res, bytes: Buffer.from(await res.arrayBuffer()) };
  }

  const pictureRef = (changes: Partial<IFederatedMediaRef> = {}): IFederatedMediaRef => ({
    guid: remote.guid("media"),
    mediaType: "user_icon",
    extension: "png",
    fileName: "bob.png",
    size: TINY_PNG.length,
    ...changes,
  });

  /** The holder answers fetches of its files with `bytes`, after `delay`; returns how often it was asked. */
  function holderServes(bytes: (path: string) => Buffer, delay = 0) {
    const asked: string[] = [];
    captureFederation(async (_domain, _method, path, options) => {
      if (!options.bytes) throw new Error(`unexpected request for ${path}`);
      asked.push(path);
      if (delay) await sleep(delay);
      return bytes(path);
    });
    return asked;
  }

  describe("ours, fetched by other instances", () => {
    it("serves an attachment only to an instance with someone who can see where it was posted", async () => {
      const { json: made } = await apiFetch(baseUrl, "/server", {
        method: "POST",
        token: alice.token,
        body: { name: "media audience" },
      });
      const serverId = made.server.id;
      const post = async (channelId: number) => {
        const upload = await apiFetch(baseUrl, "/media/pending", {
          method: "POST",
          token: alice.token,
          body: { mediaType: "message_attachment", file: "data:text/plain;base64,aGVsbG8=", filename: "hello.txt" },
        });
        assert.equal((await fetchAs(remote, upload.json.media.guid)).res.status, 404, "not until it is posted");
        const sent = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
          method: "POST",
          token: alice.token,
          body: { content: "a file", mediaIds: [upload.json.media.id] },
        });
        assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
        return upload.json.media.guid as string;
      };

      // knowing the GUID is not enough: nobody from that instance is in the server
      const open = await post(made.channels.text.id);
      assert.equal((await fetchAs(remote, open)).res.status, 404);

      const bobId = (await FederationShadows.upsertUser(remote.row, remote.user("bob")))!;
      await addTestMember(serverId, bobId);
      FederationAudience.forgetLive();
      const { res, bytes } = await fetchAs(remote, open);
      assert.equal(res.status, 200);
      assert.equal(bytes.toString(), "hello");
      assert.equal(res.headers.get("content-type"), "application/octet-stream");

      // a channel their member can't see keeps its files from them too
      const { json: staff } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
        method: "POST",
        token: alice.token,
        body: { name: "staff", type: "SERVER_TEXT", isPrivate: true, accessRoleIds: [] },
      });
      const hidden = await post(staff.channel.id);
      FederationAudience.forgetLive();
      assert.equal((await fetchAs(remote, hidden)).res.status, 404);

      assert.equal((await fetchAs(remote, `media:${LOCAL}:${randomUUID()}`)).res.status, 404);
      assert.equal((await fetchAs(remote, remote.guid("media"))).res.status, 400, "only ever our own");

      await remote.row.update({ trust: "pending" });
      assert.equal((await fetchAs(remote, open)).res.status, 403, "only to instances we trust");
    });

    it("serves what is public here by its address, such as a profile picture, as it is", async () => {
      const picture = await MediaService.createPendingMedia(alice.id, "user_icon", TINY_PNG, "me.png");
      assert.equal((await fetchAs(remote, picture.guid)).res.status, 404, "not until it is linked to something");
      await MediaService.markMedia([picture.id], "linked");
      assert.equal((await fetchAs(remote, picture.guid)).res.status, 200);
    });
  });

  describe("theirs, kept here", () => {
    it("fetches a copy's bytes the first time someone opens it, and serves them from here after", async () => {
      const ref = pictureRef();
      const copy = await FederationMedia.upsertRef(ref);
      const asked = holderServes(() => TINY_PNG);

      for (let open = 0; open < 2; open++) {
        const { res, buffer } = await apiFetch(baseUrl, `/media/user_icon/${ref.guid}`);
        assert.equal(res.status, 200);
        assert.deepEqual(Buffer.from(buffer), TINY_PNG);
      }
      assert.deepEqual(asked, [`/media/${encodeURIComponent(ref.guid)}`]);
      await copy.reload();
      assert.ok(copy.cachedAt);
      assert.ok(copy.lastAccessedAt);
    });

    it("fetches once however many open it at the same time", async () => {
      const ref = pictureRef();
      await FederationMedia.upsertRef(ref);
      const asked = holderServes(() => TINY_PNG, 100);
      const opened = await Promise.all(
        Array.from({ length: 5 }, () => apiFetch(baseUrl, `/media/user_icon/${ref.guid}`)),
      );
      assert.deepEqual(
        opened.map(({ res }) => res.status),
        [200, 200, 200, 200, 200],
      );
      assert.equal(asked.length, 1);
    });

    it("refuses a file that isn't what its name says, and doesn't ask again at once", async () => {
      const ref = pictureRef();
      await FederationMedia.upsertRef(ref);
      const asked = holderServes(() => Buffer.from("<script>alert(1)</script>"));
      for (let open = 0; open < 2; open++) {
        assert.equal((await apiFetch(baseUrl, `/media/user_icon/${ref.guid}`)).res.status, 502);
      }
      assert.equal(asked.length, 1);
    });

    it("refuses a file larger than we take of its kind", async () => {
      const ref = pictureRef({ mediaType: "custom_emoji", size: 10 });
      await FederationMedia.upsertRef(ref);
      holderServes(() => Buffer.concat([TINY_PNG, Buffer.alloc(MAX_EMOJI_IMAGE_BYTES)]));
      assert.equal((await apiFetch(baseUrl, `/media/custom_emoji/${ref.guid}`)).res.status, 502);
    });

    it("drops copies nobody opened in a while, and the least opened past the size limit", async () => {
      const refs = Array.from({ length: 4 }, () => pictureRef());
      holderServes(() => TINY_PNG);
      const copies: any[] = [];
      for (const ref of refs) {
        copies.push(await FederationMedia.upsertRef(ref));
        await apiFetch(baseUrl, `/media/user_icon/${ref.guid}`);
      }
      const day = 24 * 60 * 60 * 1000;
      for (const [index, copy] of copies.entries()) {
        await copy.update({ lastAccessedAt: new Date(Date.now() - (index === 0 ? 10 : 3 - index / 10) * day) });
      }

      enableFederation({ media: { prune: { daysSinceLastAccess: 5, maxOverallSizeGB: 0 } } });
      assert.deepEqual(await FederationMedia.pruneCache(), { unopened: 1, oversize: 0 });

      // three left, over a limit of a little over two: pruning goes down to 90% of it, so the
      // two least recently opened go
      const limit = (TINY_PNG.length * 2.2) / 1024 ** 3;
      enableFederation({ media: { prune: { daysSinceLastAccess: 0, maxOverallSizeGB: limit } } });
      assert.deepEqual(await FederationMedia.pruneCache(), { unopened: 0, oversize: 2 });
      for (const copy of copies) await copy.reload();
      assert.deepEqual(
        copies.map((copy) => !!copy.cachedAt),
        [false, false, false, true],
      );
      // dropped bytes come back when someone opens them
      assert.equal((await apiFetch(baseUrl, `/media/user_icon/${refs[0].guid}`)).res.status, 200);
    });
  });

  describe("attachments", () => {
    it("takes files someone elsewhere sends to a channel of ours by reference, and shows them here", async () => {
      const bob = remote.user("bob");
      const created = await apiFetch(baseUrl, "/server", {
        method: "POST",
        token: alice.token,
        body: { name: "Home" },
      });
      const serverId = created.json.server.id;
      const channels = await apiFetch(baseUrl, `/channel/server/${serverId}`, { token: alice.token });
      const text = channels.json.channels.find((channel: any) => channel.type === "SERVER_TEXT");
      const link = await apiFetch(baseUrl, `/server/${serverId}/invite-links`, {
        method: "POST",
        token: alice.token,
        body: {},
      });
      const { delivered } = captureFederation(() => ({ success: true, user: bob }));
      await remote.send(origin, "POST", `/invites/${link.json.link.code}/join`, undefined, { actor: bob.guid });

      const file: IFederatedMediaRef = {
        guid: remote.guid("media"),
        mediaType: "message_attachment",
        extension: "txt",
        fileName: "notes.txt",
        size: 5,
      };
      const send = (attachments: IFederatedMediaRef[]) =>
        remote.send(
          origin,
          "POST",
          `/channels/${encodeURIComponent(text.guid)}/messages`,
          { guid: remote.guid("message"), content: "", attachments },
          { actor: bob.guid },
        );
      // a file bob sends is held by his own instance
      assert.equal((await send([{ ...file, guid: `media:other.example:${randomUUID()}` }])).res.status, 400);

      const sent = await send([file]);
      assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
      assert.deepEqual(sent.json.message.attachments, [file]);
      const event = delivered.find((entry) => entry.activity.type === "message.created");
      assert.deepEqual((event!.activity.payload as any).message.attachments, [file]);

      holderServes(() => Buffer.from("notes"));
      const opened = await apiFetch(baseUrl, `/media/message_attachment/${file.guid}`, { token: alice.token });
      assert.equal(opened.res.status, 200);
      assert.equal(Buffer.from(opened.buffer).toString(), "notes");
    });

    it("sends our users' files to a channel elsewhere as references, served from here", async () => {
      const bob = remote.user("bob");
      const snapshot = remoteServerSnapshot(bob, { guid: aliceGuid, username: alice.username });
      await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
      const general = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
      const upload = await apiFetch(baseUrl, "/media/pending", {
        method: "POST",
        token: alice.token,
        body: { mediaType: "message_attachment", file: "data:text/plain;base64,SGVsbG8=", filename: "hi.txt" },
      });
      let sentBody: any = null;
      captureFederation((_domain, _method, _path, options) => {
        sentBody = options.body;
        return {
          success: true,
          message: {
            ...wireMessage(general.guid, aliceGuid, options.body.content),
            guid: options.body.guid,
            attachments: options.body.attachments,
          },
        };
      });
      const sent = await apiFetch(baseUrl, `/message/channel/${general.id}`, {
        method: "POST",
        token: alice.token,
        body: { content: "a file", mediaIds: [upload.json.media.id] },
      });
      assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
      assert.equal(sentBody.attachments.length, 1);
      assert.equal(sentBody.attachments[0].guid, upload.json.media.guid);
      assert.equal(sent.json.message.media?.[0]?.guid, upload.json.media.guid);

      // and the owner, or anyone it tells, fetches it from us
      const fetched = await fetchAs(remote, upload.json.media.guid);
      assert.equal(fetched.res.status, 200);
      assert.equal(fetched.bytes.toString(), "Hello");
    });
  });

  describe("pictures", () => {
    it("keeps the profile picture someone's own instance gives them, and lets go of the old one", async () => {
      const first = pictureRef();
      const bob = { ...remote.user("bob"), avatar: first };
      await remote.deliver(origin, remote.activity("user.updated", { user: bob }, bob.guid));
      const copy = await database.User.findOne({ where: { guid: bob.guid } });
      const icon = await database.Media.findByPk(copy.icon);
      assert.equal(icon.guid, first.guid);
      assert.equal(icon.instanceId, remote.row.id);

      const later = new Date(Date.now() + 1000).toISOString();
      await remote.deliver(
        origin,
        remote.activity("user.updated", { user: { ...bob, avatar: null, updatedAt: later } }, bob.guid),
      );
      assert.equal((await copy.reload()).icon, null);
      assert.equal(await database.Media.count({ where: { guid: first.guid } }), 0);
    });

    it("keeps their banner too, and leaves it be when an older instance says nothing of it", async () => {
      const banner = pictureRef({ mediaType: "user_banner" });
      const bob = { ...remote.user("bob"), banner };
      await remote.deliver(origin, remote.activity("user.updated", { user: bob }, bob.guid));
      const copy = await database.User.findOne({ where: { guid: bob.guid } });
      assert.equal((await database.Media.findByPk(copy.banner)).guid, banner.guid);

      const { banner: _omitted, ...older } = bob;
      const later = new Date(Date.now() + 1000).toISOString();
      await remote.deliver(origin, remote.activity("user.updated", { user: { ...older, updatedAt: later } }, bob.guid));
      assert.equal((await database.Media.findByPk((await copy.reload()).banner)).guid, banner.guid);

      const latest = new Date(Date.now() + 2000).toISOString();
      await remote.deliver(
        origin,
        remote.activity("user.updated", { user: { ...bob, banner: null, updatedAt: latest } }, bob.guid),
      );
      assert.equal((await copy.reload()).banner, null);
      assert.equal(await database.Media.count({ where: { guid: banner.guid } }), 0);
    });

    it("names a server's icon and banner in an invite preview, for the asking instance to fetch", async () => {
      const bob = remote.user("bob");
      captureFederation((_domain, _method, path) => {
        assert.equal(path, `/users/${encodeURIComponent(bob.guid)}`);
        return { success: true, user: bob };
      });
      const created = await apiFetch(baseUrl, "/server", {
        method: "POST",
        token: alice.token,
        body: { name: "Home" },
      });
      const serverId = created.json.server.id;
      const uploads = await Promise.all([
        uploadBinary(baseUrl, alice.token, "server_icon", "icon.png", await makeImage({ width: 64, height: 64 })),
        uploadBinary(baseUrl, alice.token, "server_banner", "banner.png", await makeImage({ width: 300, height: 100 })),
      ]);
      const [icon, banner] = uploads.map((upload) => upload.json.media);
      const saved = await apiFetch(baseUrl, `/server/${serverId}`, {
        method: "PATCH",
        token: alice.token,
        body: { icon: icon.id, banner: banner.id },
      });
      assert.equal(saved.res.status, 200, JSON.stringify(saved.json));
      const link = await apiFetch(baseUrl, `/server/${serverId}/invite-links`, {
        method: "POST",
        token: alice.token,
        body: {},
      });

      const preview = await remote.send(origin, "GET", `/invites/${link.json.link.code}`, undefined, {
        actor: bob.guid,
      });
      assert.equal(preview.res.status, 200, JSON.stringify(preview.json));
      const { server } = preview.json.invite;
      assert.deepEqual(
        [server.icon.guid, server.icon.mediaType, server.banner.guid, server.banner.mediaType],
        [icon.guid, "server_icon", banner.guid, "server_banner"],
      );
      // and they are what a fetch by that GUID gives
      for (const ref of [server.icon, server.banner]) {
        const { res, bytes } = await fetchAs(remote, ref.guid);
        assert.equal(res.status, 200);
        assert.equal(bytes.length, ref.size);
      }

      // a server with neither says so, rather than leaving them out
      await apiFetch(baseUrl, `/server/${serverId}`, {
        method: "PATCH",
        token: alice.token,
        body: { icon: null, banner: null },
      });
      const bare = await remote.send(origin, "GET", `/invites/${link.json.link.code}`, undefined, { actor: bob.guid });
      assert.deepEqual([bare.json.invite.server.icon, bare.json.invite.server.banner], [null, null]);
    });

    it("shows the banner, icon and inviter's picture of an invite to a server elsewhere", async () => {
      const banner = pictureRef({ mediaType: "server_banner", fileName: "banner.png" });
      const icon = pictureRef({ mediaType: "server_icon", fileName: "icon.png" });
      const avatar = pictureRef({ fileName: "bob.png" });
      const invite = {
        code: "CODE",
        server: { guid: remote.guid("server"), name: "Over There", description: null, icon, banner, memberCount: 3 },
        inviter: { ...remote.user("bob"), avatar },
        expiresAt: null,
        isMember: false,
      };
      const fetched: string[] = [];
      captureFederation((_domain, method, path, options) => {
        if (options.bytes) {
          fetched.push(path);
          return TINY_PNG;
        }
        assert.equal(`${method} ${path}`, "GET /invites/CODE");
        return { success: true, invite };
      });
      const preview = () =>
        apiFetch(baseUrl, "/server/invite-links/CODE?instance=remote.example", { token: alice.token });

      // before, an invite to a server on another instance always came back without its pictures
      const shown = (await preview()).json.invite;
      assert.equal(shown.server.banner.url, `/api/v1/media/server_banner/${banner.guid}`);
      assert.equal(shown.server.icon.url, `/api/v1/media/server_icon/${icon.guid}`);
      assert.equal(shown.inviter.icon.url, `/api/v1/media/user_icon/${avatar.guid}`);
      assert.equal(shown.inviter.banner, null);

      // each is served from here, its bytes fetched from the instance that holds them
      for (const media of [shown.server.banner, shown.server.icon, shown.inviter.icon]) {
        const { res, buffer } = await apiFetch(baseUrl, media.url.replace("/api/v1", ""));
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-type"), "image/png");
        assert.deepEqual(Buffer.from(buffer), TINY_PNG);
      }
      assert.deepEqual(
        fetched.sort(),
        [banner.guid, icon.guid, avatar.guid].map((guid) => `/media/${encodeURIComponent(guid)}`).sort(),
      );

      // looking again keeps the same copies, and an older instance's preview has no pictures to show
      await preview();
      assert.equal(await database.Media.count({ where: { guid: [banner.guid, icon.guid, avatar.guid] } }), 3);
      const { icon: _icon, banner: _banner, ...olderServer } = invite.server;
      invite.server = olderServer as typeof invite.server;
      const older = (await preview()).json.invite;
      assert.deepEqual([older.server.icon, older.server.banner], [null, null]);
    });

    it("puts the banner of a server elsewhere on a directed invite's card, following it while nobody here is in it", async () => {
      const bob = remote.user("bob");
      captureFederation((_domain, method, path, options) => {
        if (options.bytes) return TINY_PNG;
        assert.equal(`${method} ${path}`, `GET /users/${encodeURIComponent(bob.guid)}`);
        return { success: true, user: bob };
      });
      const serverGuid = remote.guid("server");
      const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();
      // each one a new invitation to the same server; `undefined` is an older owner's, which says nothing of banners
      const mirror = (banner: IFederatedMediaRef | null | undefined, updatedAt: string) =>
        ServerInviteService.mirror(remote.row, {
          guid: remote.guid("invite"),
          server: { guid: serverGuid, name: "Over There", icon: null, ...(banner === undefined ? {} : { banner }) },
          inviterGuid: bob.guid,
          inviteeGuid: aliceGuid,
          status: "pending",
          updatedAt,
        });
      const shown = async (invite: any) => {
        const [message] = await ServerInviteService.attachToMessages([
          {
            id: -1,
            channelId: -1,
            createdBy: invite.inviterId,
            inviteServerId: invite.serverId,
            inviteStatus: "pending",
          },
        ]);
        return message.invite.serverBanner?.url ?? null;
      };
      const bannerRef = () => pictureRef({ mediaType: "server_banner", fileName: "banner.png" });
      const urlOf = (ref: IFederatedMediaRef) => `/api/v1/media/server_banner/${ref.guid}`;

      // before, the copy an invitation made here had no banner, so its card had none
      const first = bannerRef();
      const invite = await mirror(first, at(1));
      assert.equal(await shown(invite), urlOf(first));
      const { res, buffer } = await apiFetch(baseUrl, urlOf(first).replace("/api/v1", ""));
      assert.equal(res.status, 200);
      assert.deepEqual(Buffer.from(buffer), TINY_PNG);

      // a later invitation brings the banner the server has now, and the old one's copy goes
      const second = bannerRef();
      const later = await mirror(second, at(2));
      assert.equal(later.serverId, invite.serverId);
      assert.equal(await shown(later), urlOf(second));
      assert.equal(await database.Media.count({ where: { guid: first.guid } }), 0);

      // an older owner's leaves it be, as does one sent before the owner's last snapshot of the server
      await mirror(undefined, at(3));
      assert.equal(await shown(later), urlOf(second));
      await database.Server.update({ remoteVersion: new Date(at(10)) }, { where: { id: invite.serverId } });
      await mirror(bannerRef(), at(4));
      assert.equal(await shown(later), urlOf(second));

      // and once someone here is in it, the owner's snapshots keep it, not invitations
      await database.ServerMember.create({ serverId: invite.serverId, userId: alice.id });
      await mirror(null, at(11));
      assert.equal(await shown(later), urlOf(second));
      await database.ServerMember.destroy({ where: { serverId: invite.serverId, userId: alice.id } });
      await mirror(null, at(12));
      assert.equal(await shown(later), null);
    });

    it("refuses a profile picture held anywhere but the person's own instance", async () => {
      const bob = { ...remote.user("bob"), avatar: pictureRef({ guid: `media:other.example:${randomUUID()}` }) };
      const { json } = await remote.deliver(origin, remote.activity("user.updated", { user: bob }, bob.guid));
      assert.equal(json.rejected, 1);
    });

    it("shows a server's icon and banner from its owner", async () => {
      const bob = remote.user("bob");
      const icon = pictureRef({ mediaType: "server_icon" });
      const snapshot: IFederatedServerSnapshot = remoteServerSnapshot(bob, {
        guid: aliceGuid,
        username: alice.username,
      });
      snapshot.server.icon = icon;
      const serverId = (await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id }))!;
      const server = await database.Server.findByPk(serverId);
      assert.equal((await database.Media.findByPk(server.icon)).guid, icon.guid);
      assert.equal(server.banner, null);
    });
  });
});
