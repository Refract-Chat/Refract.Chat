import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  displayInstanceDomain,
  displayUserAddress,
  formatGuid,
  formatUserAddress,
  guidInstance,
  isGuidOfType,
  isInstanceDomain,
  isLocalGuid,
  MAX_GUID_LENGTH,
  MAX_INSTANCE_HOST_LENGTH,
  normalizeInstanceDomain,
  parseGuid,
  parseUserAddress,
} from "../src/guid";

const UUID = "d479de4c-ad01-413e-bf47-5d85cfdb0ceb";

describe("guid", () => {
  it("round-trips a GUID, including an instance with a port", () => {
    for (const instance of ["dev.refract.chat", "localhost:8778", "localhost"]) {
      const guid = formatGuid("user", instance, UUID);
      assert.equal(guid, `user:${instance}:${UUID}`);
      assert.deepEqual(parseGuid(guid), { type: "user", instance, id: UUID });
    }
    assert.equal(guidInstance(`server_member:localhost:8778:${UUID}`), "localhost:8778");
  });

  it("rejects legacy two-part GUIDs and malformed parts", () => {
    for (const guid of [
      `user:${UUID}`,
      `user::${UUID}`,
      `User:example.com:${UUID}`,
      `user:Example.com:${UUID}`,
      `user:example.com:not-a-uuid`,
      `user:exa mple.com:${UUID}`,
      `:example.com:${UUID}`,
      42,
      null,
    ]) {
      assert.equal(parseGuid(guid), null, String(guid));
    }
    assert.throws(() => formatGuid("user", "Bad Host", UUID));
  });

  it("checks the type and owning instance", () => {
    const guid = formatGuid("channel", "a.example", UUID);
    assert.equal(isGuidOfType(guid, "channel"), true);
    assert.equal(isGuidOfType(guid, "user"), false);
    assert.equal(isLocalGuid(guid, "a.example"), true);
    assert.equal(isLocalGuid(guid, "b.example"), false);
  });

  it("preserves distinct owners, ports and object types for the same uuid", () => {
    for (const type of ["user", "server", "channel", "message", "server_member", "activity", "custom_v2"]) {
      for (const instance of ["a.example", "b.example", "localhost:8778", "localhost:8878"]) {
        const guid = formatGuid(type, instance, UUID);
        assert.deepEqual(parseGuid(guid), { type, instance, id: UUID });
        assert.equal(isGuidOfType(guid, type), true);
        assert.equal(isLocalGuid(guid, instance), true);
        assert.equal(isLocalGuid(guid, `${instance}.other`), false);
      }
    }
    assert.equal(isLocalGuid(`user:a.example:${UUID}`, "A.Example"), false);
    assert.equal(isLocalGuid(`user:localhost:8778:${UUID}`, "localhost:8878"), false);
  });

  it("rejects malformed guids consistently across the parsing helpers", () => {
    for (const value of [
      undefined,
      false,
      {},
      [],
      "",
      ` user:a.example:${UUID}`,
      `user:a.example:${UUID}\n`,
      `1user:a.example:${UUID}`,
      `user-name:a.example:${UUID}`,
      `user:a.example:${UUID.toUpperCase()}`,
      `user:a.example.:${UUID}`,
      `user:https://a.example:${UUID}`,
      `user:a.example:abc:${UUID}`,
      `user:a.example:123456:${UUID}`,
      `user:a.example:${UUID}:extra`,
    ]) {
      assert.equal(parseGuid(value), null, String(value));
      assert.equal(guidInstance(value), null, String(value));
      assert.equal(isGuidOfType(value, "user"), false, String(value));
      assert.equal(isLocalGuid(value, "a.example"), false, String(value));
    }
  });

  it("validates every formatter component without silently normalising it", () => {
    for (const type of ["", "User", "1user", "user-name"]) {
      assert.throws(() => formatGuid(type, "a.example", UUID), /Invalid GUID type/);
    }
    for (const instance of ["", "A.Example", "a.example.", "https://a.example", "a.example:abcdef"]) {
      assert.throws(() => formatGuid("user", instance, UUID), /Invalid GUID instance/);
    }
    for (const id of ["", UUID.toUpperCase(), UUID.replaceAll("-", ""), `${UUID}0`]) {
      assert.throws(() => formatGuid("user", "a.example", id), /Invalid GUID id/);
    }
  });

  it("only accepts version 4 UUIDs", () => {
    for (const id of [
      "d479de4c-ad01-113e-bf47-5d85cfdb0ceb",
      "d479de4c-ad01-513e-bf47-5d85cfdb0ceb",
      "d479de4c-ad01-413e-7f47-5d85cfdb0ceb",
      "d479de4c-ad01-413e-cf47-5d85cfdb0ceb",
    ]) {
      assert.equal(parseGuid(`user:a.example:${id}`), null, id);
      assert.throws(() => formatGuid("user", "a.example", id), /Invalid GUID id/);
    }
  });

  it("limits the type to 16 characters", () => {
    assert.equal(isGuidOfType(`${"t".repeat(16)}:a.example:${UUID}`, "t".repeat(16)), true);
    assert.equal(parseGuid(`${"t".repeat(17)}:a.example:${UUID}`), null);
  });

  it("fits the longest well-formed GUID in its 320 stored characters", () => {
    const host = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    assert.equal(host.length, MAX_INSTANCE_HOST_LENGTH);
    const guid = formatGuid("t".repeat(16), `${host}:65535`, UUID);
    assert.equal(guid.length <= MAX_GUID_LENGTH, true);
    assert.deepEqual(parseGuid(guid), { type: "t".repeat(16), instance: `${host}:65535`, id: UUID });
    assert.equal(parseGuid(`user:${host}c:${UUID}`), null);
    assert.equal(parseGuid(`user:a.example:${UUID}${"0".repeat(MAX_GUID_LENGTH)}`), null);
  });

  it("distinguishes canonical instance domains from user input", () => {
    const longest = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    for (const value of [
      "a",
      "chat.example",
      "localhost:8778",
      "a.example:1",
      "a.example:65535",
      "a-b.example",
      "a".repeat(63),
      longest,
    ]) {
      assert.equal(isInstanceDomain(value), true, value);
    }
    for (const value of [
      undefined,
      null,
      42,
      {},
      "",
      "A.example",
      "a.example.",
      "a_b.example",
      "a.example/path",
      "a.example?x",
      "a.example#x",
      "a.example:",
      "a.example:123456",
      "a.example:0",
      "a.example:01",
      "a.example:65536",
      "a..example",
      "-a.example",
      "a-.example",
      "a".repeat(64),
      `${longest}c`,
    ]) {
      assert.equal(isInstanceDomain(value), false, String(value));
    }
  });

  it("normalises instance domains from what people type", () => {
    assert.equal(normalizeInstanceDomain("Chat.Example.com"), "chat.example.com");
    assert.equal(normalizeInstanceDomain("https://chat.example.com/invite/abc"), "chat.example.com");
    assert.equal(normalizeInstanceDomain("http://localhost:8878/"), "localhost:8878");
    assert.equal(normalizeInstanceDomain("chat.example.com."), "chat.example.com");
    assert.equal(normalizeInstanceDomain("not a host"), null);
    assert.equal(normalizeInstanceDomain(""), null);
  });

  it("reads user@instance addresses", () => {
    assert.deepEqual(parseUserAddress("alice@b.example"), { username: "alice", instance: "b.example" });
    assert.deepEqual(parseUserAddress("@bob.smith@LOCALHOST:8878"), {
      username: "bob.smith",
      instance: "localhost:8878",
    });
    for (const value of [
      "alice",
      "alice@",
      "@b.example",
      "a@b@c.example",
      "al ice@b.example",
      `${"x".repeat(33)}@b.example`,
    ]) {
      assert.equal(parseUserAddress(value), null, value);
    }
    assert.equal(formatUserAddress("alice", "b.example"), "alice@b.example");
  });

  it("normalises pasted host paths, queries, fragments and trailing dots with ports", () => {
    for (const [value, expected] of [
      ["  HTTPS://Chat.Example.COM:8878/invite/code?x=1#join  ", "chat.example.com:8878"],
      ["Chat.Example.COM.:8878/invite/code", "chat.example.com:8878"],
      ["Chat.Example.COM?instance=other.example", "chat.example.com"],
      ["Chat.Example.COM#invite", "chat.example.com"],
    ]) {
      assert.equal(normalizeInstanceDomain(value), expected);
    }
    for (const value of ["https://", "https://[broken", "//chat.example", "bad_host.example", "host:abc"]) {
      assert.equal(normalizeInstanceDomain(value), null, value);
    }
  });

  it("preserves username case and accepts the username length boundary", () => {
    for (const username of ["A", "Alice_2.test-name", "x".repeat(32)]) {
      const address = formatUserAddress(username, "localhost:8878");
      assert.equal(address, `${username}@localhost:8878`);
      assert.deepEqual(parseUserAddress(`  @${username}@LOCALHOST:8878  `), {
        username,
        instance: "localhost:8878",
      });
      assert.deepEqual(parseUserAddress(address), { username, instance: "localhost:8878" });
    }
  });

  it("rejects non-string addresses and invalid username characters", () => {
    for (const value of [
      undefined,
      null,
      42,
      false,
      {},
      [],
      "",
      "@@alice@a.example",
      "alice+tag@a.example",
      "alice/name@a.example",
      "alice#1234@a.example",
      "álîce@a.example",
      "alice @a.example",
      `${"x".repeat(33)}@a.example`,
    ]) {
      assert.equal(parseUserAddress(value), null, String(value));
    }
  });
});

describe("international instance domains", () => {
  const UUID = "d479de4c-ad01-413e-bf47-5d85cfdb0ceb";
  const ASCII = "xn--bdk.xn--q9jyb4c";

  it("shows xn-- labels as the name people read", () => {
    assert.equal(displayInstanceDomain(ASCII), "ツ.みんな");
    assert.equal(displayInstanceDomain(`${ASCII}:8778`), "ツ.みんな:8778");
    assert.equal(displayInstanceDomain(`chat.${ASCII}`), "chat.ツ.みんな");
  });

  it("shows a user's address with the name people read, and its xn-- form when asked", () => {
    assert.equal(displayUserAddress(`dom@${ASCII}`), "dom@ツ.みんな");
    assert.equal(displayUserAddress(`dom@${ASCII}`, { showAscii: true }), `dom@ツ.みんな (${ASCII})`);
    assert.equal(displayUserAddress("dom@chat.example.com", { showAscii: true }), "dom@chat.example.com");
    assert.equal(displayUserAddress("dom"), "dom");
  });

  it("leaves everything else as it was", () => {
    for (const domain of ["chat.example.com", "localhost:8778", "<slug>.example.com"]) {
      assert.equal(displayInstanceDomain(domain), domain);
    }
  });

  it("doesn't let a label decode into a name it isn't", () => {
    for (const domain of ["xn--example-.com", "xn--a.example.com", "xn--99999999.com"]) {
      assert.equal(displayInstanceDomain(domain), domain);
    }
  });

  it("turns typed names into their xn-- form", () => {
    assert.equal(normalizeInstanceDomain("ツ.みんな"), ASCII);
    assert.equal(normalizeInstanceDomain("ツ.みんな:8778"), `${ASCII}:8778`);
    assert.equal(normalizeInstanceDomain("https://ツ.みんな:8778/x"), `${ASCII}:8778`);
    assert.equal(normalizeInstanceDomain(ASCII), ASCII);
    assert.deepEqual(parseUserAddress("alice@ツ.みんな"), { username: "alice", instance: ASCII });
  });

  it("only ever puts the xn-- form in a GUID", () => {
    assert.equal(isInstanceDomain("ツ.みんな"), false);
    assert.throws(() => formatGuid("user", "ツ.みんな", UUID));
    assert.equal(guidInstance(formatGuid("user", ASCII, UUID)), ASCII);
  });
});
