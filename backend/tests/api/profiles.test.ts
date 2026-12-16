import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import sharp from "sharp";
import { io as ioClient, Socket as ClientSocket } from "socket.io-client";
import { DEFAULT_PROFILE_AVATAR_MAX_KB, SocketEventType } from "@refract-chat/sdk";

import { createTestServer, createTestUser, apiFetch, setTestConfig, joinServer } from "../helpers";
import {
  makeAnimatedGif,
  makeImage,
  makeSidewaysJpeg,
  makeWebm,
  probeStreams,
  TINY_PNG,
  uploadBinary,
} from "../images";
import database from "../../models";
import MediaService, { LocalStore } from "../../src/services/media";
import ProfileVideoService from "../../src/services/profileVideo";
import UserService from "../../src/services/user";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;
let socketUrl: string;

const api = (path: string, user: TestUser, options: { method?: string; body?: unknown } = {}) =>
  apiFetch(baseUrl, path, { ...options, token: user.token } as any);

const patchProfile = (user: TestUser, body: Record<string, unknown>) => api("/user", user, { method: "PATCH", body });
const getProfile = async (viewer: TestUser, target: TestUser) =>
  (await api(`/user/${target.guid}/profile`, viewer)).json;

const befriend = (a: TestUser, b: TestUser) =>
  database.Friendship.create({ initiatorId: a.id, recipientId: b.id, status: "ACCEPTED" });

describe("profiles", () => {
  let alice: TestUser;
  let bob: TestUser;

  before(async () => {
    ({ httpServer, baseUrl, socketUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    alice = await createTestUser("profile-alice@test.com");
    bob = await createTestUser("profile-bob@test.com");
  });

  describe("editing", () => {
    it("saves every profile field and shows it on the profile", async () => {
      const { res } = await patchProfile(alice, {
        displayName: "  Alice W.  ",
        pronouns: "Mah nibba",
        bio: "hello there\r\n\r\n\r\n\r\nこんにちは",
        avatarShape: "hexagon",
        primaryColor: "#5865F2",
        accentColor: "#eb459e",
        customCss: ".profile { background: linear-gradient(var(--profile-primary), var(--profile-accent)) }",
      });
      assert.equal(res.status, 200);

      const { profile } = await getProfile(bob, alice);
      assert.equal(profile.user.displayName, "Alice W.");
      assert.equal(profile.user.avatarShape, "hexagon");
      assert.equal(profile.pronouns, "Mah nibba");
      assert.equal(profile.bio, "hello there\n\nこんにちは");
      assert.equal(profile.primaryColor, "#5865f2");
      assert.equal(profile.accentColor, "#eb459e");
      assert.match(profile.customCss, /linear-gradient/);
      assert.deepEqual(profile.badges, []);
    });

    it("carries the display name and shape in the public user wherever it appears", async () => {
      await patchProfile(alice, { displayName: "Ali", avatarShape: "squircle", searchVisibility: "everyone" });
      const { json } = await api(`/user/${alice.guid}/profile`, bob);
      assert.equal(json.profile.user.displayName, "Ali");
      assert.equal(json.profile.user.avatarShape, "squircle");
      const search = await api(`/user/search?q=${alice.username}`, bob);
      assert.equal(search.json.users[0].displayName, "Ali");
    });

    it("stores a circle as no choice, and null clears a field", async () => {
      await patchProfile(alice, { avatarShape: "square", pronouns: "they/them" });
      await patchProfile(alice, { avatarShape: "circle", pronouns: null });
      const { profile } = await getProfile(bob, alice);
      assert.equal(profile.user.avatarShape, null);
      assert.equal(profile.pronouns, null);
      // nothing left in the row, so there is no row
      assert.equal(await database.UserProfile.count({ where: { userId: alice.id } }), 0);
    });

    for (const [body, pattern] of [
      [{ displayName: "x".repeat(33) }, /at most 32/],
      [{ displayName: "evil\u202Egnp.exe" }, /reverse text direction/],
      [{ displayName: "two\nlines" }, /one line/],
      [{ pronouns: "p".repeat(41) }, /at most 40/],
      [{ bio: "b".repeat(401) }, /at most 400/],
      [{ bio: "bell\u0007" }, /control characters/],
      [{ avatarShape: "triangle" }, /shape/],
      [{ primaryColor: "red" }, /colour/],
      [{ accentColor: "#12345" }, /colour/],
      [{ customCss: 42 }, /text/],
    ] as const) {
      it(`refuses ${JSON.stringify(body).slice(0, 50)}`, async () => {
        const { res, json } = await patchProfile(alice, body);
        assert.equal(res.status, 400);
        assert.match(json.error.message, pattern);
      });
    }

    it("changes nothing when any field is refused", async () => {
      const { res } = await patchProfile(alice, { displayName: "Kept?", primaryColor: "not a colour" });
      assert.equal(res.status, 400);
      const user = await database.User.findByPk(alice.id);
      assert.equal(user.displayName, null);
    });

    it("treats an invisible display name as none", async () => {
      await patchProfile(alice, { displayName: "\u200B\u200B" });
      assert.equal((await database.User.findByPk(alice.id)).displayName, null);
    });

    it("tells the user and everyone who can see them about the change", async () => {
      await befriend(alice, bob);
      const socket: ClientSocket = ioClient(socketUrl, { path: "/api/socket.io", auth: { token: bob.token } });
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once("connect", () => resolve());
          socket.once("connect_error", reject);
        });
        const received = new Promise<any>((resolve) => socket.once(SocketEventType.USER_PROFILE_UPDATED, resolve));
        await patchProfile(alice, { displayName: "Live Alice", avatarShape: "square" });
        const event = await received;
        assert.equal(event.userId, alice.id);
        assert.equal(event.user.displayName, "Live Alice");
        assert.equal(event.user.avatarShape, "square");
        // the public shape only: no presence, no preferences
        assert.equal(event.user.activeStatus, undefined);
        assert.equal(event.user.preferences, undefined);
      } finally {
        socket.disconnect();
      }
    });
  });

  describe("custom CSS", () => {
    it("refuses CSS the compiler refuses, saying where", async () => {
      const { res, json } = await patchProfile(alice, {
        customCss: ".profile {\n  color: red;\n  background: url(https://evil.test/p.png);\n}",
      });
      assert.equal(res.status, 400);
      assert.match(json.error.message, /line 3, column 15: url\(\) is not allowed/);
    });

    it("follows the instance's CSS limit", async () => {
      await setTestConfig({ "profiles.customCssMaxBytes": 1024 });
      const long = `.profile { --x: ${"1".repeat(1100)} }`;
      const { res, json } = await patchProfile(alice, { customCss: long });
      assert.equal(res.status, 400);
      assert.match(json.error.message, /at most 1,024 bytes/);
    });

    it("stops serving CSS when the instance turns it off, and refuses new CSS, but allows removing it", async () => {
      await patchProfile(alice, { customCss: ".profile { color: red }" });
      await setTestConfig({ "profiles.customCssEnabled": false });

      assert.equal((await getProfile(bob, alice)).profile.customCss, null);
      const refused = await patchProfile(alice, { customCss: ".profile { color: blue }" });
      assert.equal(refused.res.status, 400);
      assert.match(refused.json.error.message, /turned off/);
      assert.equal((await patchProfile(alice, { customCss: null })).res.status, 200);

      // turning it back on brings back nothing, since it was removed
      await setTestConfig({ "profiles.customCssEnabled": true });
      assert.equal((await getProfile(bob, alice)).profile.customCss, null);
    });

    it("keeps CSS saved under a larger limit, but does not serve it", async () => {
      const css = `.profile { --x: ${"1".repeat(1500)} }`;
      await patchProfile(alice, { customCss: css });
      await setTestConfig({ "profiles.customCssMaxBytes": 1024 });
      assert.equal((await getProfile(bob, alice)).profile.customCss, null);
      assert.equal((await database.UserProfile.findByPk(alice.id)).customCss, css);
    });
  });

  describe("pictures", () => {
    it("gives the signed-in user their own saved picture and banner", async () => {
      const icon = await uploadBinary(baseUrl, alice.token, "user_icon", "me.png", TINY_PNG);
      const banner = await uploadBinary(baseUrl, alice.token, "user_banner", "wide.png", TINY_PNG);
      assert.equal(
        (await patchProfile(alice, { icon: icon.json.media.id, banner: banner.json.media.id })).res.status,
        200,
      );

      // what the app reads back after a save, and on every start
      const { res, json } = await api("/user", alice);
      assert.equal(res.status, 200);
      assert.equal(json.user.icon?.url, `/api/v1/media/user_icon/${icon.json.media.guid}`);
      assert.equal(json.user.banner?.url, `/api/v1/media/user_banner/${banner.json.media.guid}`);
      // a raw foreign key never passes for a picture
      assert.equal(UserService.transformToMinimal({ id: 1, icon: 5, banner: 6 })?.icon, null);
    });

    it("uploads and links a full-height background", async () => {
      const upload = await uploadBinary(
        baseUrl,
        alice.token,
        "user_background",
        "tall.png",
        await makeImage({ width: 64, height: 256 }),
      );
      assert.equal(upload.status, 200);
      const { res } = await patchProfile(alice, { background: upload.json.media.id });
      assert.equal(res.status, 200);
      const { profile } = await getProfile(bob, alice);
      assert.equal(profile.background.url, `/api/v1/media/user_background/${upload.json.media.guid}`);

      const served = await fetch(baseUrl.replace("/api/v1", "") + profile.background.url);
      assert.equal(served.status, 200);
      assert.equal(served.headers.get("content-type"), "image/png");
    });

    it("refuses files that are not really pictures, whatever they are called", async () => {
      const upload = await uploadBinary(
        baseUrl,
        alice.token,
        "user_icon",
        "icon.png",
        Buffer.from("not an image at all"),
      );
      assert.equal(upload.status, 400);
      assert.match(upload.json.error.message, /isn't a picture/);
    });

    it("stores a picture by what it is, not what it is called", async () => {
      const jpeg = await makeImage({ format: "jpeg" });
      const upload = await uploadBinary(baseUrl, alice.token, "user_icon", "really-a-jpeg.png", jpeg);
      assert.equal(upload.status, 200);
      const media = await database.Media.findByPk(upload.json.media.id);
      assert.equal(media.extension, "jpg");
    });

    it("drops metadata such as a photo's location", async () => {
      const jpeg = await makeImage({ format: "jpeg", exif: "gps-home-address" });
      assert.ok(jpeg.includes("gps-home-address"));
      const upload = await uploadBinary(baseUrl, alice.token, "user_icon", "photo.jpg", jpeg, "image/jpeg");
      assert.equal(upload.status, 200);
      await patchProfile(alice, { icon: upload.json.media.id });

      const served = Buffer.from(
        await (await fetch(baseUrl.replace("/api/v1", "") + upload.json.media.url)).arrayBuffer(),
      );
      assert.ok(!served.includes("gps-home-address"));
      assert.equal((await sharp(served).metadata()).exif, undefined);
    });

    it("cleans an animation that is not cropped as well, and keeps it moving at its own pace", async () => {
      // A GIF carries comments rather than EXIF, and a file can go on after its
      // last frame. An animation sent without a crop used to be stored as it came.
      const gif = Buffer.concat([
        await makeAnimatedGif({ width: 1200, height: 600, delay: [120, 340], loop: 3, comment: "made-at-home" }),
        Buffer.from("left-after-the-end"),
      ]);
      assert.ok(gif.includes("made-at-home"));
      assert.equal((await sharp(gif, { animated: true }).metadata()).pages, 2);
      const upload = await uploadBinary(baseUrl, alice.token, "user_icon", "wave.gif", gif, "image/gif");
      assert.equal(upload.status, 200);
      await patchProfile(alice, { icon: upload.json.media.id });

      const served = Buffer.from(
        await (await fetch(baseUrl.replace("/api/v1", "") + upload.json.media.url)).arrayBuffer(),
      );
      assert.ok(!served.includes("made-at-home"));
      assert.ok(!served.includes("left-after-the-end"));
      // scaled down to what a profile picture is kept at, as a still is
      const metadata = await sharp(served, { animated: true }).metadata();
      assert.deepEqual(
        [metadata.format, metadata.pages, metadata.width, metadata.pageHeight, metadata.delay, metadata.loop],
        ["gif", 2, 1024, 512, [120, 340], 3],
      );

      // an animated WebP does carry EXIF
      const webp = await sharp(await makeAnimatedGif(), { animated: true })
        .webp()
        .withExif({ IFD0: { Copyright: "gps-home-address" } })
        .toBuffer();
      assert.ok(webp.includes("gps-home-address"));
      const banner = await uploadBinary(baseUrl, alice.token, "user_banner", "wave.webp", webp, "image/webp");
      assert.equal(banner.status, 200);
      await patchProfile(alice, { banner: banner.json.media.id });
      const moving = Buffer.from(
        await (await fetch(baseUrl.replace("/api/v1", "") + banner.json.media.url)).arrayBuffer(),
      );
      assert.ok(!moving.includes("gps-home-address"));
      const kept = await sharp(moving, { animated: true }).metadata();
      assert.deepEqual([kept.format, kept.pages, kept.exif], ["webp", 2, undefined]);
    });

    it("keeps animations unless the instance turns them off", async () => {
      const gif = await makeAnimatedGif();
      const allowed = await uploadBinary(baseUrl, alice.token, "user_icon", "wave.gif", gif, "image/gif");
      assert.equal(allowed.status, 200);

      await setTestConfig({ "profiles.animatedImages": false });
      const refused = await uploadBinary(baseUrl, alice.token, "user_icon", "wave.gif", gif, "image/gif");
      assert.equal(refused.status, 400);
      assert.match(refused.json.error.message, /Animated pictures are turned off/);

      // a still GIF is fine
      const still = await uploadBinary(baseUrl, alice.token, "user_icon", "still.png", TINY_PNG);
      assert.equal(still.status, 200);
    });

    it("applies the instance's profile picture limits", async () => {
      await setTestConfig({ "profiles.avatarMaxKb": 16 });
      const big = await sharp({
        create: {
          width: 256,
          height: 256,
          channels: 3,
          background: "#000",
          noise: { type: "gaussian", mean: 128, sigma: 60 },
        },
      })
        .png()
        .toBuffer();
      assert.ok(big.length > 16 * 1024);

      const refused = await uploadBinary(baseUrl, alice.token, "user_icon", "big.png", big);
      assert.equal(refused.status, 413);
      // the banner has its own, larger, limit
      const banner = await uploadBinary(baseUrl, alice.token, "user_banner", "big.png", big);
      assert.equal(banner.status, 200);
    });

    it("publishes the limits, capped by the instance file limit", async () => {
      await setTestConfig({ "uploads.maxFileSizeMb": 2, "profiles.bannerMaxKb": 512 });
      const { json } = await apiFetch(baseUrl, "/instance");
      const { profiles } = json.instanceDetails;
      assert.equal(profiles.avatarMaxBytes, 2 * 1024 * 1024);
      assert.ok(DEFAULT_PROFILE_AVATAR_MAX_KB * 1024 > 2 * 1024 * 1024);
      assert.equal(profiles.bannerMaxBytes, 512 * 1024);
      assert.deepEqual(profiles.customCss, { enabled: true, maxBytes: 16 * 1024 });
    });

    it("refuses invalid profile settings", async () => {
      await assert.rejects(setTestConfig({ "profiles.avatarMaxKb": 1 }), /avatarMaxKb must be a whole number/);
      await assert.rejects(
        setTestConfig({ "profiles.customCssMaxBytes": 10 ** 6 }),
        /customCssMaxBytes must be a whole number/,
      );
      await assert.rejects(setTestConfig({ "profiles.animatedImages": "yes" }), /animatedImages must be true or false/);
      await assert.rejects(setTestConfig({ "profiles.somethingElse": 1 }), /is not a setting/);
    });
  });

  describe("video pictures", () => {
    let clip: Buffer | null;
    const origin = () => baseUrl.replace("/api/v1", "");

    before(async function () {
      clip = makeWebm({ width: 320, height: 180 });
      // CI installs ffmpeg; a machine without it skips rather than fails
      if (!clip || !(await ProfileVideoService.isAvailable())) this.skip();
    });

    // off until an admin turns it on; each test starts from a fresh database
    beforeEach(async () => {
      await setTestConfig({ "profiles.videoImages": true });
    });

    it("re-encodes a WebM profile picture: cropped, silent, without metadata, with a poster", async () => {
      const upload = await uploadBinary(
        baseUrl,
        alice.token,
        "user_icon",
        "me.webm",
        clip!,
        "video/webm",
        "40,0,180,180",
      );
      assert.equal(upload.status, 200);
      const media = await database.Media.findByPk(upload.json.media.id);
      assert.equal(media.extension, "webm");
      assert.equal((await patchProfile(alice, { icon: upload.json.media.id })).res.status, 200);

      const { json } = await api("/user", alice);
      assert.equal(json.user.icon.extension, "webm");
      assert.equal(json.user.icon.posterUrl, `${json.user.icon.url}/poster`);

      const served = await fetch(origin() + json.user.icon.url);
      assert.equal(served.headers.get("content-type"), "video/webm");
      const bytes = Buffer.from(await served.arrayBuffer());
      assert.ok(!bytes.includes("recorded-at-home"));
      assert.deepEqual(probeStreams(bytes), [{ type: "video", width: 180, height: 180 }]);

      const poster = await fetch(origin() + json.user.icon.posterUrl);
      assert.equal(poster.headers.get("content-type"), "image/webp");
      const still = await sharp(Buffer.from(await poster.arrayBuffer())).metadata();
      assert.deepEqual([still.format, still.width, still.height], ["webp", 180, 180]);

      // what others are sent carries it too, so it can play wherever she appears
      const { profile } = await getProfile(bob, alice);
      assert.equal(profile.user.icon.extension, "webm");
      assert.equal(profile.user.icon.posterUrl, json.user.icon.posterUrl);
    });

    it("takes a banner too, but not a background, and deletes the poster with the video", async () => {
      const banner = await uploadBinary(baseUrl, alice.token, "user_banner", "wide.webm", clip!, "video/webm");
      assert.equal(banner.status, 200);
      await patchProfile(alice, { banner: banner.json.media.id });
      const { json } = await api("/user", alice);
      assert.equal((await fetch(origin() + json.user.banner.posterUrl)).status, 200);

      const background = await uploadBinary(baseUrl, alice.token, "user_background", "tall.webm", clip!, "video/webm");
      assert.equal(background.status, 400);

      // replacing it leaves the video for the sweep, which takes its poster too
      const picture = await uploadBinary(baseUrl, alice.token, "user_banner", "wide.png", TINY_PNG);
      await patchProfile(alice, { banner: picture.json.media.id });
      await MediaService.cleanupUnlinkedMedia();
      assert.equal(await database.Media.findByPk(banner.json.media.id), null);
      await assert.rejects(LocalStore.getLocalFilePath("user_banner", banner.json.media.guid, "poster.webp"));
      await assert.rejects(LocalStore.getLocalFilePath("user_banner", banner.json.media.guid, "webm"));
      // a picture has no poster to ask for
      const still = await uploadBinary(baseUrl, alice.token, "user_icon", "still.png", TINY_PNG);
      await patchProfile(alice, { icon: still.json.media.id });
      const { json: withPicture } = await api("/user", alice);
      assert.equal(withPicture.user.icon.posterUrl, undefined);
      assert.equal((await fetch(`${origin()}${withPicture.user.icon.url}/poster`)).status, 404);
    });

    it("follows the instance's switches, and refuses what is not really a video", async () => {
      assert.equal((await apiFetch(baseUrl, "/instance")).json.instanceDetails.profiles.videoImages, true);

      for (const profiles of [
        { "profiles.videoImages": false },
        { "profiles.videoImages": true, "profiles.animatedImages": false },
      ]) {
        await setTestConfig(profiles);
        assert.equal((await apiFetch(baseUrl, "/instance")).json.instanceDetails.profiles.videoImages, false);
        const refused = await uploadBinary(baseUrl, alice.token, "user_icon", "me.webm", clip!, "video/webm");
        assert.equal(refused.status, 400);
        assert.match(refused.json.error.message, /turned off/);
      }
      await setTestConfig({ "profiles.videoImages": true, "profiles.animatedImages": true });

      const fake = await uploadBinary(baseUrl, alice.token, "user_icon", "me.webm", TINY_PNG, "video/webm");
      assert.equal(fake.status, 400);
      assert.match(fake.json.error.message, /isn't a WebM video/);

      // only avatars and banners may be sent as video at all
      const emoji = await uploadBinary(baseUrl, alice.token, "server_icon", "icon.webm", clip!, "video/webm");
      assert.equal(emoji.status, 400);
    });
  });

  describe("framing pictures", () => {
    const stored = async (media: { url: string }) => {
      const bytes = Buffer.from(await (await fetch(baseUrl.replace("/api/v1", "") + media.url)).arrayBuffer());
      return sharp(bytes, { animated: true }).metadata();
    };
    const link = (field: string, id: number) => patchProfile(alice, { [field]: id });

    it("keeps the part of a picture its owner framed", async () => {
      const upload = await uploadBinary(
        baseUrl,
        alice.token,
        "user_icon",
        "wide.png",
        await makeImage({ width: 300, height: 200 }),
        "image/png",
        "50,20,100,100",
      );
      assert.equal(upload.status, 200);
      await link("icon", upload.json.media.id);
      const metadata = await stored(upload.json.media);
      assert.deepEqual([metadata.width, metadata.height], [100, 100]);
    });

    it("measures the crop on the picture turned the right way up", async () => {
      // stored 60 wide and 40 high, shown 40 wide and 60 high
      const sideways = await makeSidewaysJpeg(60, 40);
      const upload = await uploadBinary(
        baseUrl,
        alice.token,
        "user_banner",
        "phone.jpg",
        sideways,
        "image/jpeg",
        "0,10,40,30",
      );
      assert.equal(upload.status, 200);
      await link("banner", upload.json.media.id);
      const metadata = await stored(upload.json.media);
      assert.deepEqual([metadata.width, metadata.height], [40, 30]);
      assert.equal(metadata.orientation, undefined);

      // 50 is inside the stored width but outside the upright one
      const outside = await uploadBinary(
        baseUrl,
        alice.token,
        "user_banner",
        "phone.jpg",
        sideways,
        "image/jpeg",
        "50,0,5,5",
      );
      assert.equal(outside.status, 400);
      assert.match(outside.json.error.message, /outside the picture, which is 40×60/);
    });

    it("trims a crop that runs a little past the edge", async () => {
      const upload = await uploadBinary(
        baseUrl,
        alice.token,
        "user_icon",
        "square.png",
        await makeImage({ width: 64, height: 64 }),
        "image/png",
        "10,10,56,56",
      );
      assert.equal(upload.status, 200);
      await link("icon", upload.json.media.id);
      const metadata = await stored(upload.json.media);
      assert.deepEqual([metadata.width, metadata.height], [54, 54]);
    });

    it("crops every frame of an animation, so it keeps moving", async () => {
      const upload = await uploadBinary(
        baseUrl,
        alice.token,
        "user_icon",
        "wave.gif",
        await makeAnimatedGif(),
        "image/gif",
        "2,2,4,4",
      );
      assert.equal(upload.status, 200);
      await link("icon", upload.json.media.id);
      const metadata = await stored(upload.json.media);
      assert.equal(metadata.format, "gif");
      assert.equal(metadata.pages, 2);
      assert.deepEqual([metadata.width, metadata.pageHeight], [4, 4]);
    });

    it("scales large pictures down to what each kind needs", async () => {
      const upload = await uploadBinary(
        baseUrl,
        alice.token,
        "user_icon",
        "huge.png",
        await makeImage({ width: 2000, height: 1500 }),
      );
      assert.equal(upload.status, 200);
      await link("icon", upload.json.media.id);
      const metadata = await stored(upload.json.media);
      assert.deepEqual([metadata.width, metadata.height], [1024, 768]);
    });

    it("refuses a crop on anything but a profile picture, or one it cannot read", async () => {
      const attachment = await uploadBinary(
        baseUrl,
        alice.token,
        "message_attachment",
        "a.png",
        TINY_PNG,
        "image/png",
        "0,0,1,1",
      );
      assert.equal(attachment.status, 400);
      assert.match(attachment.json.error.message, /can be cropped/);
      for (const crop of ["0,0,0,10", "1,2,3", "-1,0,5,5", "a,b,c,d", "0,0,999999,5"]) {
        const bad = await uploadBinary(baseUrl, alice.token, "user_icon", "a.png", TINY_PNG, "image/png", crop);
        assert.equal(bad.status, 400, crop);
      }
    });
  });

  describe("what you have in common", () => {
    it("lists mutual friends, not counting each other", async () => {
      const carol = await createTestUser("profile-carol@test.com");
      const dave = await createTestUser("profile-dave@test.com");
      await befriend(alice, bob);
      await befriend(alice, carol);
      await befriend(bob, carol);
      await befriend(bob, dave);

      const { profile } = await getProfile(alice, bob);
      assert.deepEqual(
        profile.mutualFriends.map((user: any) => user.id),
        [carol.id],
      );
      assert.equal(profile.mutualFriends[0].activeStatus, undefined);
    });

    it("lists mutual servers the viewer can see, with the other person's nickname", async () => {
      const shared = (await api("/server", alice, { method: "POST", body: { name: "Shared" } })).json.server.id;
      const onlyBob = (await api("/server", bob, { method: "POST", body: { name: "Bob's" } })).json.server.id;
      await joinServer(baseUrl, shared, alice.token, bob.token);
      await database.ServerMember.update({ nickname: "Bobby" }, { where: { serverId: shared, userId: bob.id } });

      const { profile } = await getProfile(alice, bob);
      assert.deepEqual(profile.mutualServers, [{ id: shared, name: "Shared", icon: null, nickname: "Bobby" }]);
      assert.ok(!profile.mutualServers.some((server: any) => server.id === onlyBob));
    });

    it("has nothing in common with yourself", async () => {
      const { profile } = await getProfile(alice, alice);
      assert.deepEqual(profile.mutualServers, []);
      assert.deepEqual(profile.mutualFriends, []);
    });

    it("404s for someone who does not exist", async () => {
      const { res } = await api("/user/999999/profile", alice);
      assert.equal(res.status, 404);
    });
  });

  describe("private notes", () => {
    it("keeps a note about someone that only its author sees", async () => {
      const { res, json } = await api(`/peer/${bob.id}`, alice, {
        method: "PATCH",
        body: { note: "  met at the meetup  " },
      });
      assert.equal(res.status, 200);
      assert.equal(json.peerSetting.note, "met at the meetup");

      const mine = (await api("/peer", alice)).json.peerSettings;
      assert.equal(mine.find((setting: any) => setting.peerId === bob.id).note, "met at the meetup");
      const theirs = (await api("/peer", bob)).json.peerSettings;
      assert.equal(theirs.length, 0);
    });

    it("clearing the note drops a row with nothing else in it", async () => {
      await api(`/peer/${bob.id}`, alice, { method: "PATCH", body: { note: "x" } });
      await api(`/peer/${bob.id}`, alice, { method: "PATCH", body: { note: "" } });
      assert.equal(await database.UserPeerSetting.count({ where: { userId: alice.id } }), 0);
    });

    it("refuses a note that is too long", async () => {
      const { res } = await api(`/peer/${bob.id}`, alice, { method: "PATCH", body: { note: "n".repeat(257) } });
      assert.equal(res.status, 400);
    });
  });

  describe("moderation", () => {
    it("lets instance moderators reset someone's customisation, but not an admin's", async () => {
      const mod = await createTestUser("profile-mod@test.com");
      await UserService.setInstanceRole(mod.id, "MOD");
      const upload = await uploadBinary(baseUrl, alice.token, "user_banner", "b.png", TINY_PNG);
      await patchProfile(alice, {
        displayName: "Rude name",
        bio: "rude bio",
        customCss: ".profile { color: red }",
        banner: upload.json.media.id,
      });

      const { res } = await api(`/admin/users/${alice.guid}/profile/reset`, mod, { method: "POST" });
      assert.equal(res.status, 200);
      const { profile } = await getProfile(bob, alice);
      assert.equal(profile.user.displayName, null);
      assert.equal(profile.user.banner, null);
      assert.equal(profile.bio, null);
      assert.equal(profile.customCss, null);
      assert.equal((await database.Media.findByPk(upload.json.media.id)).status, "removed");

      await UserService.setInstanceRole(bob.id, "ADMIN");
      const refused = await api(`/admin/users/${bob.guid}/profile/reset`, mod, { method: "POST" });
      assert.equal(refused.res.status, 403);
      const ordinary = await api(`/admin/users/${bob.guid}/profile/reset`, alice, { method: "POST" });
      assert.equal(ordinary.res.status, 403);
    });

    it("removes a deleted account's profile and badges", async () => {
      await patchProfile(alice, { bio: "bye" });
      await database.UserBadge.create({ badgeId: 1, userId: alice.id, serverId: 0 });
      await api("/user", alice, { method: "DELETE", body: { currentPassword: "password" } });
      assert.equal(await database.UserProfile.count({ where: { userId: alice.id } }), 0);
      assert.equal(await database.UserBadge.count({ where: { userId: alice.id } }), 0);
    });
  });
});
