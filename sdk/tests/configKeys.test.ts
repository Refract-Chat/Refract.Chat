import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  CONFIG_KEYS,
  CONFIG_PAGES,
  ConfigValueError,
  configProviderId,
  findConfigKey,
  normalizeConfigValue,
} from "../src/configKeys";

const check = (key: string, value: unknown) => normalizeConfigValue(findConfigKey(key)!, key, value);

describe("config catalogue", () => {
  it("has unique keys whose defaults pass their own validation", () => {
    assert.equal(new Set(CONFIG_KEYS.map((entry) => entry.key)).size, CONFIG_KEYS.length);
    for (const entry of CONFIG_KEYS) {
      // a required field's empty default only means "not set yet"
      if (entry.required && entry.default === "") continue;
      assert.doesNotThrow(() => normalizeConfigValue(entry, entry.key, entry.default), entry.key);
    }
  });

  it("shows every group on exactly one page, and labels every key", () => {
    const groups = CONFIG_PAGES.flatMap((page) => page.groups.map((group) => group.id));
    assert.equal(new Set(groups).size, groups.length);
    for (const entry of CONFIG_KEYS) {
      assert.ok(groups.includes(entry.group), entry.key);
      assert.ok(entry.label, entry.key);
    }
  });

  it("finds a provider's keys by their pattern", () => {
    assert.equal(findConfigKey("auth.providers.google.clientSecret")?.secret, true);
    assert.equal(configProviderId("auth.providers.my-sso.clientId"), "my-sso");
    assert.equal(findConfigKey("auth.providers.Not Valid.clientId"), undefined);
    assert.equal(findConfigKey("auth.providers.google.unknown"), undefined);
    assert.equal(findConfigKey("nothing.here"), undefined);
  });

  it("normalizes lists and addresses", () => {
    assert.deepEqual(check("uploads.attachmentExtensions", [".PNG", "png", " pdf "]), ["png", "pdf"]);
    assert.deepEqual(check("federation.blockedInstances", ["Chat.Example.com", "chat.example.com"]), [
      "chat.example.com",
    ]);
    assert.equal(check("gifs.gifgooderUrl", "https://gif.example.test/"), "https://gif.example.test");
    assert.equal(check("gifs.gifgooderUrl", ""), "");
  });

  it("rejects values outside each key's type and range", () => {
    for (const [key, value] of [
      ["auth.registrationPolicy", "anyone"],
      ["auth.email.enabled", "yes"],
      ["servers.buzzCooldownSeconds", 0],
      ["profiles.avatarMaxKb", 1.5],
      ["rateLimits.messagesPerMinute", -1],
      ["uploads.attachmentExtensions", ["../etc"]],
      ["uploads.attachmentExtensions", []],
      ["soundboard.audioExtensions", ["exe"]],
      ["federation.allowedInstances", ["not a domain"]],
      ["gifs.gifgooderUrl", "https://gif.example.test/api"],
      ["auth.providers.google.tokenUrl", "javascript:alert(1)"],
      ["auth.providers.google.clientId", " "],
      ["gifs.klipyApiKey", "key/../../other"],
    ] as const) {
      assert.throws(() => check(key, value), ConfigValueError, `${key}=${JSON.stringify(value)}`);
    }
  });
});
