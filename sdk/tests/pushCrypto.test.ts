import assert from "node:assert/strict";
import { createCipheriv } from "node:crypto";
import { describe, it } from "mocha";

import {
  PUSH_PAYLOAD_AAD,
  PUSH_PAYLOAD_MAX_BYTES,
  base64UrlToBytes,
  bytesToBase64Url,
  decryptPushPayload,
  encodePushKey,
  encryptPushPayload,
  isValidPushKey,
  parsePushPayload,
  pushPayloadSize,
} from "../src/pushCrypto";
import { DEFAULT_PUSH_PREFERENCES, resolvePushPreferences } from "../src/pushPreferences";
import { maskSpoilers, messagePreviewText } from "../src/messagePreview";
import type { IPushPayload } from "../src/types/push";

const KEY = encodePushKey(Uint8Array.from({ length: 32 }, (_, index) => index));
const OTHER_KEY = encodePushKey(Uint8Array.from({ length: 32 }, (_, index) => 255 - index));
const NONCE = Uint8Array.from({ length: 12 }, (_, index) => 100 + index);

const payload = (changes: Partial<IPushPayload> = {}): IPushPayload => ({
  v: 1,
  type: "message",
  instanceUrl: "https://chat.example.com",
  userId: 7,
  channelId: 10,
  serverId: null,
  messageId: 30,
  title: "alice",
  body: "are we still on for tonight? 🌙",
  sentAt: 1760349806000,
  ...changes,
});

describe("push encryption", () => {
  it("round-trips a payload with the device's key", () => {
    const sealed = encryptPushPayload(KEY, payload());
    assert.deepEqual(decryptPushPayload(KEY, sealed), payload());
  });

  it("encrypts and preserves sender avatars and group conversation titles", () => {
    const message = payload({
      sender: { id: 2, name: "Alice", avatarUrl: "https://chat.example.com/api/v1/media/user_icon/alice/poster" },
      conversationTitle: "#general · Friends",
    });
    const sealed = encryptPushPayload(KEY, message);
    assert.deepEqual(decryptPushPayload(KEY, sealed), message);
    assert.equal(sealed.includes("Alice"), false);
    assert.equal(sealed.includes("user_icon"), false);
  });

  it("uses a fresh nonce for every push", () => {
    assert.notEqual(encryptPushPayload(KEY, payload()), encryptPushPayload(KEY, payload()));
  });

  it("matches AES-256-GCM as Node and CryptoKit compute it: nonce, then ciphertext and tag", () => {
    const plaintext = Buffer.from(JSON.stringify(payload()), "utf8");
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(base64UrlToBytes(KEY)!), NONCE);
    cipher.setAAD(Buffer.from(PUSH_PAYLOAD_AAD, "utf8"));
    const expected = Buffer.concat([Buffer.from(NONCE), cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    assert.equal(encryptPushPayload(KEY, payload(), NONCE), expected.toString("base64url"));
  });

  it("refuses the wrong key, an altered ciphertext and garbage", () => {
    const sealed = encryptPushPayload(KEY, payload());
    assert.equal(decryptPushPayload(OTHER_KEY, sealed), null);
    const flipped = sealed.slice(0, 20) + (sealed[20] === "A" ? "B" : "A") + sealed.slice(21);
    assert.equal(decryptPushPayload(KEY, flipped), null);
    assert.equal(decryptPushPayload(KEY, "not base64!"), null);
    assert.equal(decryptPushPayload(KEY, ""), null);
    assert.equal(decryptPushPayload(KEY, 42), null);
  });

  it("refuses a sealed payload that is not a valid push", () => {
    const sealed = encryptPushPayload(KEY, { ...payload(), userId: -1 } as IPushPayload);
    assert.equal(decryptPushPayload(KEY, sealed), null);
  });

  it("refuses payloads too large for the providers", () => {
    assert.throws(() => encryptPushPayload(KEY, payload({ body: "x".repeat(PUSH_PAYLOAD_MAX_BYTES) })));
    assert.ok(pushPayloadSize(payload()) < PUSH_PAYLOAD_MAX_BYTES);
  });

  it("only accepts 32-byte base64url keys", () => {
    assert.ok(isValidPushKey(KEY));
    assert.equal(isValidPushKey(KEY.slice(1)), false);
    assert.equal(isValidPushKey(`${KEY.slice(0, 42)}=`), false);
    assert.equal(isValidPushKey(null), false);
  });

  it("encodes base64url canonically", () => {
    for (const length of [0, 1, 2, 3, 4, 31, 32, 33]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37) % 256);
      const text = bytesToBase64Url(bytes);
      assert.equal(text, Buffer.from(bytes).toString("base64url"));
      assert.deepEqual(base64UrlToBytes(text), bytes);
    }
    // "AB" leaves non-zero spare bits: another spelling of "AA"
    assert.equal(base64UrlToBytes("AB"), null);
    assert.equal(base64UrlToBytes("A"), null);
  });
});

describe("parsePushPayload", () => {
  it("ignores malformed optional identity data without dropping the message", () => {
    for (const sender of [
      null,
      [],
      {},
      { id: -1, name: "Alice" },
      { id: 2, name: " " },
      { id: 2, name: "x".repeat(121) },
    ]) {
      const opened = parsePushPayload({ ...payload(), sender, conversationTitle: 42 });
      assert.deepEqual(opened, payload());
    }
  });

  it("preserves preview policy and strips identity from a hidden preview", () => {
    for (const preview of ["full", "sender", "none"] as const) {
      const opened = parsePushPayload(
        payload({ preview, sender: { id: 2, name: "Alice" }, conversationTitle: "Friends" }),
      );
      assert.equal(opened?.preview, preview);
      assert.equal(!!opened?.sender, preview !== "none");
      assert.equal(!!opened?.conversationTitle, preview !== "none");
    }
    assert.equal(parsePushPayload({ ...payload(), preview: "bogus" })?.preview, undefined);
  });

  it("only accepts bounded HTTPS avatar URLs without credentials or fragments", () => {
    for (const avatarUrl of [
      "http://chat.example.com/alice.png",
      "file:///alice.png",
      "javascript:alert(1)",
      "https://user:password@chat.example.com/alice.png",
      "https://chat.example.com/alice.png#private",
      "https://chat.example.com/" + "x".repeat(2048),
      "not a URL",
    ]) {
      const opened = parsePushPayload(payload({ sender: { id: 2, name: "Alice", avatarUrl } }));
      assert.deepEqual(opened?.sender, { id: 2, name: "Alice" });
    }
    assert.equal(parsePushPayload(payload({ conversationTitle: "x".repeat(121) }))?.conversationTitle, undefined);
  });

  it("does not treat calls or test pushes as message communication intents", () => {
    for (const type of ["incoming_call", "test"] as const) {
      const opened = parsePushPayload(
        payload({ type, sender: { id: 2, name: "Alice" }, conversationTitle: "Friends" }),
      );
      assert.equal(opened?.sender, undefined);
      assert.equal(opened?.conversationTitle, undefined);
    }
  });

  it("needs a channel except on a test push", () => {
    assert.equal(parsePushPayload({ ...payload(), channelId: undefined }), null);
    assert.ok(parsePushPayload({ ...payload({ type: "test" }), channelId: undefined }));
  });

  it("opens event invitations and reminders by their event, keeping only the fields their buttons need", () => {
    const about = (changes: Partial<IPushPayload>) => ({
      ...payload({ serverId: 4, eventId: 9, ...changes }),
      channelId: undefined,
      messageId: undefined,
    });
    const invitation = about({
      type: "event_invitation",
      invitationId: 12,
      startsAt: "2026-12-05T10:30:00.000Z",
      allDay: false,
    });
    assert.deepEqual(parsePushPayload(invitation), {
      v: 1,
      type: "event_invitation",
      instanceUrl: "https://chat.example.com",
      userId: 7,
      serverId: 4,
      eventId: 9,
      invitationId: 12,
      startsAt: "2026-12-05T10:30:00.000Z",
      allDay: false,
      title: "alice",
      body: "are we still on for tonight? 🌙",
      sentAt: 1760349806000,
    });
    const reminder = parsePushPayload(about({ type: "event_reminder", reminderId: 31, canSnooze: true }));
    assert.deepEqual(
      [reminder?.eventId, reminder?.reminderId, reminder?.canSnooze, reminder?.startsAt],
      [9, 31, true, undefined],
    );
    // a reminder too close to the start, or one that does not say, has nothing to snooze to
    assert.equal(parsePushPayload(about({ type: "event_reminder", reminderId: 31 }))?.canSnooze, false);
    // encrypted and opened again it is the same push
    assert.deepEqual(decryptPushPayload(KEY, encryptPushPayload(KEY, invitation as IPushPayload)), {
      ...parsePushPayload(invitation),
    });

    for (const broken of [
      about({ type: "event_invitation" }),
      about({ type: "event_invitation", invitationId: 0 }),
      about({ type: "event_reminder" }),
      about({ type: "event_reminder", reminderId: 31, eventId: undefined }),
      about({ type: "event_invitation", invitationId: 12, serverId: null }),
      about({ type: "event_invitation", invitationId: 12, eventId: -2 }),
    ]) {
      assert.equal(parsePushPayload(broken), null, JSON.stringify(broken));
    }
    // a start that is not a date is left out rather than shown, and other kinds never carry event fields
    assert.equal(
      parsePushPayload(about({ type: "event_invitation", invitationId: 12, startsAt: "soon" }))?.startsAt,
      undefined,
    );
    const message = parsePushPayload(payload({ eventId: 9, invitationId: 12, reminderId: 3, canSnooze: true }));
    assert.deepEqual(
      [message?.eventId, message?.invitationId, message?.reminderId, message?.canSnooze],
      [undefined, undefined, undefined, undefined],
    );
  });

  it("refuses unknown types, versions and instance URLs with credentials", () => {
    assert.equal(parsePushPayload({ ...payload(), type: "secret" }), null);
    assert.equal(parsePushPayload({ ...payload(), v: 2 }), null);
    assert.equal(parsePushPayload(payload({ instanceUrl: "https://user:pass@chat.example.com" })), null);
    assert.equal(parsePushPayload(payload({ instanceUrl: "javascript:alert(1)" })), null);
  });
});

describe("resolvePushPreferences", () => {
  it("fills in the defaults", () => {
    assert.deepEqual(resolvePushPreferences(undefined), DEFAULT_PUSH_PREFERENCES);
    assert.deepEqual(resolvePushPreferences({}), DEFAULT_PUSH_PREFERENCES);
  });

  it("keeps saved choices and drops values that are not choices", () => {
    const resolved = resolvePushPreferences({
      pushEnabled: false,
      pushServerMessages: "all",
      pushAfterIdleMinutes: 0,
      pushPreview: "bogus" as never,
      pushCalls: "yes" as never,
      pushRingAllDevices: true,
    });
    assert.equal(resolved.enabled, false);
    assert.equal(resolved.serverMessages, "all");
    assert.equal(resolved.afterIdleMinutes, 0);
    assert.equal(resolved.preview, "full");
    assert.equal(resolved.calls, true);
    assert.equal(resolved.ringAllDevices, true);
    // event invitations and reminders reach phones unless switched off
    assert.equal(resolved.events, true);
    assert.equal(resolvePushPreferences({ pushEvents: false }).events, false);
    assert.equal(resolvePushPreferences({ pushEvents: "no" as never }).events, true);
    assert.equal(resolvePushPreferences({ pushRingAllDevices: "true" as never }).ringAllDevices, false);
  });
});

describe("messagePreviewText", () => {
  it("names mentions, swaps GIFs and masks spoilers", () => {
    const text = messagePreviewText("hey <@user:12> look ||the ending|| `||code||`", {
      mentionLabel: (mention) => (mention.id === 12 ? "@bob" : "@?"),
    });
    assert.equal(text, "hey @bob look [spoiler] `||code||`");
    assert.equal(maskSpoilers("a ||b|| c"), "a [spoiler] c");
  });

  it("folds whitespace for one-line previews and truncates by character", () => {
    assert.equal(messagePreviewText(" a\n\n  b ", { singleLine: true }), "a b");
    assert.equal(messagePreviewText("🌙🌙🌙🌙", { maxLength: 3 }), "🌙🌙…");
    assert.equal(messagePreviewText(null), "");
  });
});
