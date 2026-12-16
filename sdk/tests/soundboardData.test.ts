import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { canSendSoundboardData, parseSoundboardData, SoundboardDataReceiver } from "../src/soundboardData";
import type { ISoundboardSound } from "../src/types/api.base";

const packet = (soundId: number | null, sequence = 1, serverId = 4) =>
  new TextEncoder().encode(JSON.stringify({ serverId, soundId, sequence }));
const sound = { id: 8, serverId: 4, url: "/server-owned.mp3" } as ISoundboardSound;
const serverGuid = "server:host.example:11111111-1111-4111-8111-111111111111";
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

describe("mobile soundboard data", () => {
  it("requires both the server's soundboard source grant and data publishing", () => {
    assert.equal(canSendSoundboardData(undefined), false);
    assert.equal(canSendSoundboardData({ canPublish: true, canPublishData: true, canPublishSources: [1, 2] }), false);
    assert.equal(canSendSoundboardData({ canPublish: false, canPublishData: true, canPublishSources: [0] }), false);
    assert.equal(canSendSoundboardData({ canPublish: true, canPublishData: false, canPublishSources: [0] }), false);
    assert.equal(canSendSoundboardData({ canPublish: true, canPublishData: true, canPublishSources: [0, 1] }), true);
  });

  it("accepts only small ID packets, ignoring any supplied media address", () => {
    for (const value of [
      null,
      {},
      { serverId: -1, soundId: 8, sequence: 1 },
      { serverId: 4, soundId: "8", sequence: 1 },
      { serverId: 4, soundId: 8, sequence: 0 },
      { serverId: 4, soundId: 8, sequence: 1, serverGuid: "server:invalid" },
      { serverId: 4, soundId: 8, sequence: 1, serverGuid: serverGuid.replace("server:", "user:") },
    ]) {
      assert.equal(parseSoundboardData(new TextEncoder().encode(JSON.stringify(value))), null);
    }
    assert.equal(parseSoundboardData(new Uint8Array(513)), null);
    assert.equal(parseSoundboardData(new TextEncoder().encode("{")), null);
    assert.deepEqual(
      parseSoundboardData(
        new TextEncoder().encode(
          JSON.stringify({ serverId: 4, soundId: 8, sequence: 2, url: "https://attacker.test" }),
        ),
      ),
      { serverId: 4, soundId: 8, sequence: 2 },
    );
  });

  it("matches a federated server by GUID and resolves its sound using the receiver's local server ID", async () => {
    const played: number[] = [];
    const receiver = new SoundboardDataReceiver({
      serverId: 4,
      serverGuid,
      allowed: () => true,
      sounds: async () => [sound, { ...sound, id: 9, serverId: 75 }],
      prepare: async (entry) => entry.id,
      play: (_identity, _sound, id) => {
        played.push(id);
        return () => {};
      },
    });
    const federatedPacket = (soundId: number, sequence: number, guid = serverGuid, id = 75) =>
      new TextEncoder().encode(JSON.stringify({ serverId: id, serverGuid: guid, soundId, sequence }));
    // A matching numeric ID cannot override a different global server identity.
    await receiver.receive(federatedPacket(8, 1, serverGuid.replace("host.example", "other.example"), 4), "alice");
    await receiver.receive(federatedPacket(9, 1), "alice");
    assert.deepEqual(played, []);
    await receiver.receive(federatedPacket(8, 2), "alice");
    assert.deepEqual(played, [8]);
    // Legacy clients in the same instance still use the numeric server ID.
    await receiver.receive(packet(8, 3), "alice");
    assert.deepEqual(played, [8, 8]);
    receiver.dispose();
  });

  it("resolves files from this server and never loads a sound for an unauthorized sender", async () => {
    let allowed = false;
    const played: string[] = [];
    const receiver = new SoundboardDataReceiver({
      serverId: 4,
      allowed: () => allowed,
      sounds: async () => [sound, { ...sound, id: 9, serverId: 5 }],
      prepare: async (entry) => entry.url,
      play: (_identity, _entry, url) => {
        played.push(url);
        return () => {};
      },
    });
    await receiver.receive(packet(8), "alice");
    assert.deepEqual(played, []);
    allowed = true;
    await receiver.receive(packet(8, 1, 5), "alice");
    await receiver.receive(packet(9, 1), "alice");
    assert.deepEqual(played, []);
    await receiver.receive(packet(8, 2), "alice");
    assert.deepEqual(played, [sound.url]);
    await receiver.receive(packet(8, 2), "alice");
    assert.equal(played.length, 1);
    receiver.dispose();
  });

  for (const reason of ["stop", "permission", "leave"] as const) {
    it(`cancels a pending download after ${reason}`, async () => {
      const download = deferred<string>();
      let allowed = true;
      let played = false;
      const receiver = new SoundboardDataReceiver({
        serverId: 4,
        allowed: () => allowed,
        sounds: async () => [sound],
        prepare: () => download.promise,
        play: () => {
          played = true;
          return () => {};
        },
      });
      const pending = receiver.receive(packet(8), "alice");
      await Promise.resolve();
      if (reason === "stop") await receiver.receive(packet(null, 2), "alice");
      if (reason === "permission") {
        allowed = false;
        receiver.refresh();
      }
      if (reason === "leave") receiver.dispose();
      download.resolve("cached-file");
      await pending;
      assert.equal(played, false);
    });
  }

  it("stops playing clips on replacement and permission revocation", async () => {
    let allowed = true;
    let stops = 0;
    const receiver = new SoundboardDataReceiver({
      serverId: 4,
      allowed: () => allowed,
      sounds: async () => [sound],
      prepare: async () => "file",
      play: () => () => {
        stops++;
      },
    });
    await receiver.receive(packet(8), "alice");
    await receiver.receive(packet(8, 2), "alice");
    assert.equal(stops, 1);
    allowed = false;
    receiver.refresh();
    assert.equal(stops, 2);
    receiver.dispose();
    await receiver.receive(packet(8, 3), "alice");
    assert.equal(stops, 2);
  });

  it("accepts a fresh sequence when the same participant leaves and rejoins", async () => {
    let plays = 0;
    const receiver = new SoundboardDataReceiver({
      serverId: 4,
      allowed: () => true,
      sounds: async () => [sound],
      prepare: async () => "file",
      play: () => {
        plays++;
        return () => {};
      },
    });
    await receiver.receive(packet(8, 10), "alice");
    receiver.forget("alice");
    await receiver.receive(packet(8, 1), "alice");
    assert.equal(plays, 2);
    receiver.dispose();
  });

  it("mutes manual clips immediately while preserving one authenticated entrance per join", async () => {
    let muted = false;
    const played: boolean[] = [];
    let stops = 0;
    const receiver = new SoundboardDataReceiver({
      serverId: 4,
      allowed: () => true,
      muted: () => muted,
      entranceSound: () => sound.id,
      sounds: async () => [sound],
      prepare: async () => "file",
      play: (_identity, _sound, _file, entrance) => {
        played.push(entrance);
        return () => {
          stops++;
        };
      },
    });
    await receiver.receive(packet(8), "alice");
    muted = true;
    receiver.refresh();
    assert.equal(stops, 1);
    await receiver.receive(packet(8, 2), "alice");
    assert.deepEqual(played, [false]);
    const entrance = (soundId: number, sequence: number) =>
      new TextEncoder().encode(JSON.stringify({ serverId: 4, soundId, sequence, kind: "entrance" }));
    await receiver.receive(entrance(9, 3), "alice");
    assert.deepEqual(played, [false]);
    await receiver.receive(entrance(8, 4), "alice");
    assert.deepEqual(played, [false, true]);
    receiver.refresh();
    await receiver.receive(packet(null, 5), "alice");
    await receiver.receive(packet(8, 6), "alice");
    await receiver.receive(entrance(8, 7), "alice");
    assert.equal(stops, 1);
    assert.deepEqual(played, [false, true]);
    receiver.forget("alice");
    await receiver.receive(entrance(8, 1), "alice");
    assert.deepEqual(played, [false, true, true]);
    receiver.dispose();
  });

  it("checks peer mutes again after a pending download and resumes future clips when unmuted", async () => {
    const download = deferred<string>();
    let muted = false;
    let plays = 0;
    const receiver = new SoundboardDataReceiver({
      serverId: 4,
      allowed: () => true,
      muted: () => muted,
      sounds: async () => [sound],
      prepare: () => download.promise,
      play: () => {
        plays++;
        return () => {};
      },
    });
    const pending = receiver.receive(packet(8), "alice");
    await Promise.resolve();
    muted = true;
    receiver.refresh();
    download.resolve("file");
    await pending;
    assert.equal(plays, 0);
    muted = false;
    await receiver.receive(packet(8, 2), "alice");
    assert.equal(plays, 1);
    receiver.dispose();
  });
});
