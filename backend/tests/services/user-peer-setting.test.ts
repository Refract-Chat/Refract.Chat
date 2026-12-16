import { describe, it, beforeEach } from "mocha";
import assert from "node:assert/strict";

import UserPeerSettingService from "../../src/services/userPeerSetting";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ChannelReadService from "../../src/services/channelRead";
import MessageService from "../../src/services/message";
import { createTestUser } from "../helpers";
import database from "../../models";

describe("user peer setting service", () => {
  let owner: { id: number; guid: string; username: string; token: string };
  let peer: { id: number; guid: string; username: string; token: string };

  beforeEach(async () => {
    owner = await createTestUser(`peer-owner-${Date.now()}@test.com`);
    peer = await createTestUser(`peer-peer-${Date.now()}@test.com`);
    UserPeerSettingService.clearMaskCache();
  });

  it("stores a status mask and reports it to the peer as viewer", async () => {
    await UserPeerSettingService.update(owner.id, peer.id, { maskedStatus: "offline" });
    UserPeerSettingService.clearMaskCache();

    const masks = await UserPeerSettingService.getMasksForViewer(peer.id);
    assert.strictEqual(masks.get(owner.id), "offline");

    // the mask is directed: the owner sees nothing masked from them
    const reverse = await UserPeerSettingService.getMasksForViewer(owner.id);
    assert.strictEqual(reverse.size, 0);
  });

  it("clearing the mask removes it for the viewer", async () => {
    await UserPeerSettingService.update(owner.id, peer.id, { maskedStatus: "dnd" });
    await UserPeerSettingService.update(owner.id, peer.id, { maskedStatus: null });
    UserPeerSettingService.clearMaskCache();

    const masks = await UserPeerSettingService.getMasksForViewer(peer.id);
    assert.strictEqual(masks.has(owner.id), false);
  });

  it("rejects a status that is not a real one", async () => {
    await assert.rejects(
      () => UserPeerSettingService.update(owner.id, peer.id, { maskedStatus: "invisible" }),
      /invalid maskedStatus/,
    );
  });

  it("refuses settings about yourself", async () => {
    await assert.rejects(
      () => UserPeerSettingService.update(owner.id, owner.id, { isMuted: true }),
      /cannot set peer settings for yourself/,
    );
  });

  it("removes the row once every setting is back to its default", async () => {
    await UserPeerSettingService.update(owner.id, peer.id, { isMuted: true, volumePercent: 250 });

    const stored = await database.UserPeerSetting.findOne({ where: { userId: owner.id, peerId: peer.id } });
    assert.ok(stored, "precondition: a row exists while a setting is set");

    await UserPeerSettingService.update(owner.id, peer.id, { isMuted: false, volumePercent: null });

    const afterwards = await database.UserPeerSetting.findOne({ where: { userId: owner.id, peerId: peer.id } });
    assert.strictEqual(afterwards, null, "the row is dropped rather than left holding defaults");
  });

  it("treats 100% volume as the default rather than storing it", async () => {
    const result = await UserPeerSettingService.update(owner.id, peer.id, { volumePercent: 100 });
    assert.strictEqual(result.volumePercent, null);

    const stored = await database.UserPeerSetting.findOne({ where: { userId: owner.id, peerId: peer.id } });
    assert.strictEqual(stored, null);
  });

  it("accepts volume up to 400% and rejects beyond it", async () => {
    const loud = await UserPeerSettingService.update(owner.id, peer.id, { volumePercent: 400 });
    assert.strictEqual(loud.volumePercent, 400);

    await assert.rejects(
      () => UserPeerSettingService.update(owner.id, peer.id, { volumePercent: 401 }),
      /volumePercent must be between 0 and 400/,
    );

    await assert.rejects(
      () => UserPeerSettingService.update(owner.id, peer.id, { volumePercent: -1 }),
      /volumePercent must be between 0 and 400/,
    );
  });

  it("keeps a volume for the mobile app apart from the desktop one, defaulting to 100%", async () => {
    // someone boosted on their desktop is not boosted when they call from their phone
    const boosted = await UserPeerSettingService.update(owner.id, peer.id, { volumePercent: 400 });
    assert.strictEqual(boosted.mobileVolumePercent, null);

    await UserPeerSettingService.update(owner.id, peer.id, { mobileVolumePercent: 60 });
    let setting = (await UserPeerSettingService.listForUser(owner.id)).find((item) => item.peerId === peer.id);
    assert.deepStrictEqual([setting.volumePercent, setting.mobileVolumePercent], [400, 60]);

    await assert.rejects(
      () => UserPeerSettingService.update(owner.id, peer.id, { mobileVolumePercent: 401 }),
      /mobileVolumePercent must be between 0 and 400/,
    );

    // the desktop volume back to its default leaves a row for the mobile one alone
    await UserPeerSettingService.update(owner.id, peer.id, { volumePercent: null });
    setting = (await UserPeerSettingService.listForUser(owner.id)).find((item) => item.peerId === peer.id);
    assert.deepStrictEqual([setting.volumePercent, setting.mobileVolumePercent], [null, 60]);

    // 100% is its default too, and with nothing else set the row goes
    const cleared = await UserPeerSettingService.update(owner.id, peer.id, { mobileVolumePercent: 100 });
    assert.strictEqual(cleared.mobileVolumePercent, null);
    assert.strictEqual(await database.UserPeerSetting.findOne({ where: { userId: owner.id, peerId: peer.id } }), null);
  });

  it("keeps settings independent of each other", async () => {
    await UserPeerSettingService.update(owner.id, peer.id, { volumePercent: 200 });
    await UserPeerSettingService.update(owner.id, peer.id, { maskedStatus: "idle" });

    const settings = await UserPeerSettingService.listForUser(owner.id);
    const setting = settings.find((item) => item.peerId === peer.id);

    assert.ok(setting);
    assert.strictEqual(setting.volumePercent, 200, "setting the mask did not disturb the volume");
    assert.strictEqual(setting.maskedStatus, "idle");
    assert.strictEqual(setting.isMuted, false);
  });

  it("persists soundboard muting independently of notification mute and voice volume", async () => {
    const muted = await UserPeerSettingService.update(owner.id, peer.id, { soundboardMuted: true });
    assert.strictEqual(muted.soundboardMuted, true);
    assert.strictEqual(muted.isMuted, false);
    assert.strictEqual(muted.volumePercent, null);
    assert.strictEqual(muted.mobileVolumePercent, null);
    assert.deepStrictEqual(await UserPeerSettingService.getMutedPeerIds(owner.id), []);

    await UserPeerSettingService.update(owner.id, peer.id, { isMuted: true, volumePercent: 160 });
    let setting = (await UserPeerSettingService.listForUser(owner.id)).find((item) => item.peerId === peer.id);
    assert.deepStrictEqual([setting.soundboardMuted, setting.isMuted, setting.volumePercent], [true, true, 160]);

    await UserPeerSettingService.update(owner.id, peer.id, { soundboardMuted: false });
    setting = (await UserPeerSettingService.listForUser(owner.id)).find((item) => item.peerId === peer.id);
    assert.deepStrictEqual([setting.soundboardMuted, setting.isMuted, setting.volumePercent], [false, true, 160]);
  });

  it("keeps a row for soundboard mute alone and removes it when unmuted", async () => {
    await UserPeerSettingService.update(owner.id, peer.id, { soundboardMuted: true });
    await UserPeerSettingService.update(owner.id, peer.id, { volumePercent: 100, isMuted: false });
    assert.strictEqual((await UserPeerSettingService.listForUser(owner.id))[0].soundboardMuted, true);

    const cleared = await UserPeerSettingService.update(owner.id, peer.id, { soundboardMuted: false });
    assert.strictEqual(cleared.soundboardMuted, false);
    assert.deepStrictEqual(await UserPeerSettingService.listForUser(owner.id), []);
  });

  it("rejects non-boolean soundboard mute values", async () => {
    for (const soundboardMuted of [null, "false", 0, 1, {}]) {
      await assert.rejects(
        () => UserPeerSettingService.update(owner.id, peer.id, { soundboardMuted: soundboardMuted as any }),
        /soundboardMuted must be a boolean/,
      );
    }
    assert.deepStrictEqual(await UserPeerSettingService.listForUser(owner.id), []);
  });

  it("a muted peer raises no unread count", async () => {
    const createdServer = await ServerService.create({
      name: `peer-mute-server-${Date.now()}`,
      description: "muting test",
      createdBy: peer.id,
    });

    const channelId = createdServer.channels.text.id;
    await ServerMemberService.addMember(createdServer.server.id, owner.id);
    await ChannelReadService.initializeChannelRead(owner.id, channelId);

    await MessageService.create({ channelId, createdBy: peer.id, content: "before muting" });

    const before = await ChannelReadService.getUnreadCount(owner.id, channelId);
    assert.strictEqual(before, 1, "precondition: an unmuted peer does count");

    await UserPeerSettingService.update(owner.id, peer.id, { isMuted: true });

    const after = await ChannelReadService.getUnreadCount(owner.id, channelId);
    assert.strictEqual(after, 0);

    // the aggregate the sidebar badges use has to agree with the single channel
    const counts = await ChannelReadService.getChannelUnreadCounts(owner.id);
    assert.strictEqual(counts[channelId], 0);
  });

  it("muting one peer leaves other people's messages counting", async () => {
    const third = await createTestUser(`peer-third-${Date.now()}@test.com`);

    const createdServer = await ServerService.create({
      name: `peer-mute-mixed-${Date.now()}`,
      description: "muting test",
      createdBy: peer.id,
    });

    const channelId = createdServer.channels.text.id;
    await ServerMemberService.addMember(createdServer.server.id, owner.id);
    await ServerMemberService.addMember(createdServer.server.id, third.id);
    await ChannelReadService.initializeChannelRead(owner.id, channelId);

    await UserPeerSettingService.update(owner.id, peer.id, { isMuted: true });

    await MessageService.create({ channelId, createdBy: peer.id, content: "muted" });
    await MessageService.create({ channelId, createdBy: third.id, content: "not muted" });

    const unread = await ChannelReadService.getUnreadCount(owner.id, channelId);
    assert.strictEqual(unread, 1);
  });
});
