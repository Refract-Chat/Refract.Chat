import { describe, it, before, beforeEach } from "mocha";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createVault, importVaultIdentity, unlockVault } from "../src/vaultCrypto.js";
import {
  channelDayKey,
  createChannelKeyEpoch,
  decryptMessage,
  encryptMessage,
  encryptedMentions,
  isChannelKeyShare,
  isEncryptedMentions,
  isEncryptedMessage,
  messageKey,
  openChannelKeyShare,
  openMessageWithKey,
  sameMentions,
  shareChannelKey,
  verifyChannelKeyEpoch,
} from "../src/conversationCrypto.js";
import { base64UrlToBytes, bytesToBase64Url } from "../src/pushCrypto.js";
import type { IVaultIdentity, IVaultPublicKeys } from "../src/types/vault.js";
import type { IChannelDayKey, IChannelKeyEpoch } from "../src/types/e2ee.js";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const flip = (value: string) => {
  const decoded = base64UrlToBytes(value)!;
  decoded[0] ^= 1;
  return bytesToBase64Url(decoded);
};
const guid = (type: string) => `${type}:test.example:${randomUUID()}`;

interface Person {
  identity: IVaultIdentity;
  keys: IVaultPublicKeys;
}
async function person(): Promise<Person> {
  const userGuid = guid("user");
  const { vault } = await createVault(userGuid, "a separate vault password");
  const identity = await importVaultIdentity(await unlockVault(vault, userGuid, "a separate vault password"));
  return { identity, keys: vault.publicKeys };
}

describe("encrypted conversations", () => {
  let alice: Person, bob: Person, carol: Person;
  let channelGuid: string;
  let epoch: IChannelKeyEpoch;
  let key: IChannelDayKey;
  const day = 20_000;

  before(async function () {
    this.timeout(30_000);
    [alice, bob, carol] = await Promise.all([person(), person(), person()]);
  });
  beforeEach(async () => {
    channelGuid = guid("channel");
    ({ epoch, key } = await createChannelKeyEpoch(alice.identity, { channelGuid, epoch: 0, reason: "enabled", day }));
  });

  it("derives the documented day, message and commitment values", async () => {
    // known-answer vectors: any other implementation of refract-e2ee-v1 must produce these
    const held = {
      channelGuid: "channel:test.example:00000000-0000-4000-8000-000000000001",
      epoch: 0,
      day: 20_000,
      key: Uint8Array.from({ length: 32 }, (_, index) => index),
    };
    const next = await channelDayKey(held, 20_001);
    const week = await channelDayKey(held, 20_007);
    assert.equal(hex(next.key), "7da46318fd5307164c9aa3f87cd6f29e1bf593c45e5cec5f73a3b4c1b5b1bcdf");
    assert.equal(hex(week.key), "286dcc086c34b8192875565197a41e4a35a1ad144d971311b940e3c8c9145f44");
    assert.deepEqual((await channelDayKey(next, 20_007)).key, week.key);
    const secret = await messageKey(week, {
      senderGuid: "user:test.example:00000000-0000-4000-8000-000000000002",
      messageGuid: "message:test.example:00000000-0000-4000-8000-000000000003",
    });
    assert.equal(hex(secret), "1f542a6261fb346280415fb565227dceabec1a378a6e99de738509737c1b81ac");
    await assert.rejects(channelDayKey(week, 20_006), /No key/);
    await assert.rejects(channelDayKey(held, 20_000 + 367), /No key/);
  });

  it("gives the epoch's key to a member through a share only they can open", async () => {
    assert.equal(await verifyChannelKeyEpoch(epoch, alice.keys), true);
    assert.equal(await verifyChannelKeyEpoch(epoch, bob.keys), false);
    assert.equal(await verifyChannelKeyEpoch({ ...epoch, startDay: day + 1 }, alice.keys), false);
    const share = await shareChannelKey(alice.identity, key, bob.keys);
    assert.equal(isChannelKeyShare(share), true);
    const opened = await openChannelKeyShare(bob.identity, share, alice.keys, epoch);
    assert.deepEqual(opened, key);
    await assert.rejects(openChannelKeyShare(carol.identity, share, alice.keys, epoch), /integrity/);
    await assert.rejects(
      openChannelKeyShare(bob.identity, { ...share, recipientGuid: carol.keys.userGuid }, alice.keys, epoch),
      /integrity/,
    );
    await assert.rejects(openChannelKeyShare(bob.identity, share, carol.keys, epoch), /integrity/);
    // a member can't pass off another key as the epoch's: the epoch committed to its key
    const other = { ...key, key: crypto.getRandomValues(new Uint8Array(32)) };
    const fake = await shareChannelKey(carol.identity, other, bob.keys);
    await assert.rejects(openChannelKeyShare(bob.identity, fake, carol.keys, epoch), /epoch's key/);
  });

  it("decrypts for members, and a later day's key opens only that day onward", async () => {
    const bobs = await openChannelKeyShare(
      bob.identity,
      await shareChannelKey(alice.identity, key, bob.keys),
      alice.keys,
      epoch,
    );
    const first = { channelGuid, messageGuid: guid("message") };
    const later = { channelGuid, messageGuid: guid("message") };
    const text = "hello <@guid:" + bob.keys.userGuid + ">";
    const early = await encryptMessage(alice.identity, key, first.messageGuid, { content: text }, day);
    const late = await encryptMessage(alice.identity, key, later.messageGuid, { content: "two days on" }, day + 2);
    assert.equal(isEncryptedMessage(early), true);
    assert.equal(JSON.stringify(early).includes("hello"), false);
    assert.deepEqual(await decryptMessage(early, first, alice.keys, bobs), { content: text });
    assert.deepEqual(await decryptMessage(late, later, alice.keys, bobs), { content: "two days on" });
    // carol joins with history from the next day only
    const fromNext = await channelDayKey(key, day + 1);
    const carols = await openChannelKeyShare(
      carol.identity,
      await shareChannelKey(bob.identity, fromNext, carol.keys),
      bob.keys,
      epoch,
    );
    assert.deepEqual(await decryptMessage(late, later, alice.keys, carols), { content: "two days on" });
    await assert.rejects(decryptMessage(early, first, alice.keys, carols), /No key/);
    // bob replies with the key he was given
    const reply = { channelGuid, messageGuid: guid("message") };
    const sent = await encryptMessage(bob.identity, bobs, reply.messageGuid, { content: "hi" }, day + 2);
    assert.deepEqual(await decryptMessage(sent, reply, bob.keys, key), { content: "hi" });
  });

  it("refuses tampering, a forged sender, a moved message and another epoch's key", async () => {
    const context = { channelGuid, messageGuid: guid("message") };
    const message = await encryptMessage(alice.identity, key, context.messageGuid, { content: "secret" }, day);
    const { key: nextKey } = await createChannelKeyEpoch(alice.identity, {
      channelGuid,
      epoch: 1,
      reason: "access_lost",
      day,
    });
    for (const [tampered, using, sender, expected] of [
      [{ ...message, ciphertext: flip(message.ciphertext) }, key, alice.keys, /integrity/],
      [{ ...message, keyCommitment: flip(message.keyCommitment) }, key, alice.keys, /integrity/],
      [{ ...message, day: day + 1 }, key, alice.keys, /integrity/],
      [message, key, bob.keys, /integrity/],
      [{ ...message, epoch: 1 }, nextKey, alice.keys, /integrity/],
    ] as const) {
      await assert.rejects(decryptMessage(tampered, context, sender, using), expected);
    }
    await assert.rejects(
      decryptMessage(message, { channelGuid, messageGuid: guid("message") }, alice.keys, key),
      /integrity/,
    );
    await assert.rejects(
      decryptMessage(message, { channelGuid: guid("channel"), messageGuid: context.messageGuid }, alice.keys, key),
      /No key/,
    );
  });

  it("proves a reported message's sender and text with that message's key alone", async () => {
    const context = { channelGuid, messageGuid: guid("message") };
    const message = await encryptMessage(alice.identity, key, context.messageGuid, { content: "reported" }, day);
    const secret = await messageKey(key, { messageGuid: context.messageGuid, senderGuid: alice.keys.userGuid });
    assert.deepEqual(await openMessageWithKey(message, context, alice.keys, secret), { content: "reported" });
    const otherSecret = await messageKey(key, { messageGuid: guid("message"), senderGuid: alice.keys.userGuid });
    await assert.rejects(openMessageWithKey(message, context, alice.keys, otherSecret), /integrity/);
    await assert.rejects(openMessageWithKey(message, context, bob.keys, secret), /integrity/);
  });

  it("lists who a message mentions, outside code, in a form the server can check", () => {
    const user = guid("user");
    const role = guid("role");
    const mentions = encryptedMentions(
      `hi <@guid:${user}> and <@guid:${role}> @everyone \`@channel <@guid:${guid("user")}>\``,
    );
    assert.deepEqual(mentions, { users: [user], roles: [role], everyone: true, channel: false });
    assert.equal(isEncryptedMentions(mentions), true);
    assert.equal(sameMentions(mentions, encryptedMentions(`@everyone <@guid:${role}> <@guid:${user}>`)), true);
    assert.equal(sameMentions(mentions, encryptedMentions(`<@guid:${user}>`)), false);
    const [first, second] = [guid("user"), guid("user")].sort();
    assert.equal(isEncryptedMentions({ ...mentions, users: [second, first] }), false);
    assert.equal(isEncryptedMentions({ ...mentions, users: [first, first] }), false);
  });

  it("validates envelopes strictly and boundedly", async () => {
    const message = await encryptMessage(alice.identity, key, guid("message"), { content: "x" }, day);
    assert.equal(isEncryptedMessage({ ...message, scheme: "refract-e2ee-v2" }), false);
    assert.equal(isEncryptedMessage({ ...message, extra: 1 }), false);
    assert.equal(isEncryptedMessage({ ...message, ciphertext: "a".repeat(90_000) }), false);
    await assert.rejects(
      encryptMessage(alice.identity, key, guid("message"), { content: "x".repeat(70_000) }, day),
      /too long/,
    );
  });
});
