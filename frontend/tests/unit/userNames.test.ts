import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { getUserAddress, getUserDisplayName, getUsername } from "../../src/lib/userNames.ts";

describe("federated display names", () => {
  it("shows the handle while preserving the full address on the user record", () => {
    const user = { username: "CelBreaker@remote.example", instance: "remote.example" };
    assert.equal(getUserDisplayName(user), "CelBreaker");
    assert.equal(user.username, "CelBreaker@remote.example");
  });

  it("preserves chosen display names, including an instance-like suffix", () => {
    assert.equal(
      getUserDisplayName({
        username: "celbreaker@remote.example",
        instance: "remote.example",
        displayName: "Artist@remote.example",
      }),
      "Artist@remote.example",
    );
  });

  it("does not infer federation from a local or unknown account's username", () => {
    assert.equal(getUsername({ username: "name@remote.example" }), "name@remote.example");
    assert.equal(getUsername({ username: "name@remote.example", instance: null }), "name@remote.example");
  });

  it("only removes a matching trailing instance, preserving a nonempty handle", () => {
    assert.equal(getUsername({ username: "name@other.example", instance: "remote.example" }), "name@other.example");
    assert.equal(
      getUsername({ username: "name@remote.example.extra", instance: "remote.example" }),
      "name@remote.example.extra",
    );
    assert.equal(getUsername({ username: "name@alias@remote.example", instance: "remote.example" }), "name@alias");
    assert.equal(getUsername({ username: "@remote.example", instance: "remote.example" }), "@remote.example");
    assert.equal(getUsername({ username: "name", instance: "remote.example" }), "name");
  });

  it("matches domain case without changing the handle's case", () => {
    assert.equal(getUsername({ username: "CelBreaker@REMOTE.EXAMPLE", instance: "remote.example" }), "CelBreaker");
  });

  it("says who someone is whatever they are shown as: a handle here, an address from elsewhere", () => {
    assert.equal(getUserAddress({ username: "bear", displayName: "Bear" }), "@bear");
    assert.equal(
      getUserAddress({ username: "MrCel@remote.example", instance: "remote.example", displayName: "Cel" }),
      "MrCel@remote.example",
    );
    // an international instance reads as its name, as everywhere else it is shown
    assert.equal(
      getUserAddress({ username: "mika@xn--bdk.xn--q9jyb4c", instance: "xn--bdk.xn--q9jyb4c" }),
      "mika@ツ.みんな",
    );
  });
});
