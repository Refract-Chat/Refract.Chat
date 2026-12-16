import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { activeMobilePlatform } from "../../src/lib/mobilePresence";

describe("mobile presence selection", () => {
  it("uses the most recently active foreground device and ignores background phones", () => {
    const desktop = { lastActiveAt: 200 };
    const phone = { lastActiveAt: 300, mobilePlatform: "ios", foreground: true };
    assert.equal(activeMobilePlatform([desktop, phone]), "ios");
    assert.equal(activeMobilePlatform([desktop, { ...phone, foreground: false }]), null);
    assert.equal(activeMobilePlatform([{ ...desktop, lastActiveAt: 400 }, phone]), null);
    assert.equal(activeMobilePlatform([phone, { lastActiveAt: 400, mobilePlatform: "android" }]), "android");
    assert.equal(activeMobilePlatform([phone, { ...desktop, lastActiveAt: 300 }]), null);
  });

  it("rejects unknown platforms and never labels bots as mobile", () => {
    assert.equal(activeMobilePlatform([]), null);
    assert.equal(activeMobilePlatform([{ mobilePlatform: "windows" }]), null);
    assert.equal(activeMobilePlatform([{ mobilePlatform: "android", isBot: true }]), null);
  });
});
