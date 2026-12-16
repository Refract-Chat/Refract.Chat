import assert from "node:assert/strict";

import { describe, it } from "mocha";

import { AuthEndpoint } from "../src/endpoints/auth";
import {
  createHandoffVerifier,
  handoffChallenge,
  HANDOFF_STATE_PREFIX,
  isHandoffOAuthState,
  isHandoffToken,
} from "../src/loginHandoff";

describe("login handoff", () => {
  it("derives the challenge as base64url(SHA-256(verifier))", async () => {
    // SHA-256("abc") from FIPS 180-2, unpadded base64url
    assert.equal(await handoffChallenge("abc"), "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
  });

  it("makes 43-character verifiers that the server accepts", async () => {
    const verifier = createHandoffVerifier();
    assert.equal(verifier.length, 43);
    assert.ok(isHandoffToken(verifier));
    assert.notEqual(createHandoffVerifier(), verifier);
    assert.ok(isHandoffToken(await handoffChallenge(verifier)));
  });

  it("recognises only handoff states by prefix", () => {
    assert.equal(isHandoffOAuthState(`${HANDOFF_STATE_PREFIX}abc`), true);
    assert.equal(isHandoffOAuthState("abc"), false);
    assert.equal(isHandoffOAuthState(undefined), false);
  });

  it("rejects tokens that are the wrong length or alphabet", () => {
    assert.equal(isHandoffToken("short"), false);
    assert.equal(isHandoffToken("a".repeat(42) + "+"), false);
    assert.equal(isHandoffToken(null), false);
  });
});

describe("login handoff endpoints", () => {
  it("sends the challenge as a query parameter on the login start", async () => {
    const calls: any[] = [];
    const endpoint = new AuthEndpoint({
      get: async (...args: any[]) => {
        calls.push(args);
        return { success: true, authUrl: "https://idp.example/auth" };
      },
    } as any);
    await endpoint.getOAuthLoginUrl("google", "challenge-value");
    assert.equal(calls[0][0], "/auth/oauth/google/login");
    assert.deepEqual(calls[0][1], { params: { handoff_challenge: "challenge-value" } });
  });

  it("keeps the plain login start unchanged without a challenge", async () => {
    const calls: any[] = [];
    const endpoint = new AuthEndpoint({
      get: async (...args: any[]) => {
        calls.push(args);
        return { success: true, authUrl: "https://idp.example/auth" };
      },
    } as any);
    await endpoint.getOAuthLoginUrl("google");
    assert.deepEqual(calls[0][1], {});
  });

  it("posts the outcome and the poll, keeping the verifier out of the URL", async () => {
    const calls: any[] = [];
    const endpoint = new AuthEndpoint({
      post: async (...args: any[]) => {
        calls.push(args);
        return { success: true };
      },
    } as any);
    await endpoint.completeOAuthHandoff("google", "handoff.state-1", { code: "code-1" });
    await endpoint.completeOAuthHandoff("google", "handoff.state-2", { error: "access_denied" });
    await endpoint.pollLoginHandoff("verifier-1");
    assert.deepEqual(calls[0], ["/auth/oauth/google/handoff/complete", { state: "handoff.state-1", code: "code-1" }]);
    assert.deepEqual(calls[1], [
      "/auth/oauth/google/handoff/complete",
      { state: "handoff.state-2", error: "access_denied" },
    ]);
    assert.deepEqual(calls[2], ["/auth/handoff/poll", { verifier: "verifier-1" }]);
  });
});
