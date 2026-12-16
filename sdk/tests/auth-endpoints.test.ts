import assert from "node:assert/strict";

import { describe, it } from "mocha";

import { AuthEndpoint } from "../src/endpoints/auth";
import { API_ERROR_MESSAGES } from "../src/types/errors";

type Call = { method: string; url: string; data?: unknown; config?: unknown };

// a RESTClient stand-in that records every request and answers with `reply`
const recordingClient = (reply: unknown = { success: true }) => {
  const calls: Call[] = [];
  const record =
    (method: string) =>
    async (url: string, dataOrConfig?: unknown, config?: unknown): Promise<unknown> => {
      calls.push({ method, url, data: dataOrConfig, config });
      return reply;
    };
  const client = {
    get: async (url: string, config?: unknown) => {
      calls.push({ method: "GET", url, config });
      return reply;
    },
    post: record("POST"),
    delete: async (url: string, config?: unknown) => {
      calls.push({ method: "DELETE", url, config });
      return reply;
    },
  };
  return { client, calls };
};

describe("sdk auth account endpoints", () => {
  it("requests and completes an email change against the change routes", async () => {
    const { client, calls } = recordingClient({ success: true, userId: 3 });
    const auth = new AuthEndpoint(client as any);
    await auth.requestEmailChange("new@example.test", "current-password");
    await auth.completeEmailChange("validation-token");
    assert.deepEqual(calls, [
      {
        method: "POST",
        url: "/auth/email/change/request",
        data: { email: "new@example.test", password: "current-password" },
        config: undefined,
      },
      {
        method: "POST",
        url: "/auth/email/change/complete",
        data: { validationToken: "validation-token" },
        config: undefined,
      },
    ]);
  });

  it("adds an email method through the add routes", async () => {
    const { client, calls } = recordingClient();
    const auth = new AuthEndpoint(client as any);
    await auth.requestAddEmail("first@example.test", "a-password");
    await auth.completeAddEmail("add-token");
    assert.deepEqual(
      calls.map((call) => [call.method, call.url, call.data]),
      [
        ["POST", "/auth/email/add", { email: "first@example.test", password: "a-password" }],
        ["POST", "/auth/email/add/complete", { validationToken: "add-token" }],
      ],
    );
  });

  it("starts a link without sending absent optional fields", async () => {
    const { client, calls } = recordingClient();
    const auth = new AuthEndpoint(client as any);
    await auth.startOAuthLink("google");
    await auth.startOAuthLink("github", { currentPassword: "pw", handoffChallenge: "challenge" });
    assert.deepEqual(
      calls.map((call) => [call.url, call.data]),
      [
        ["/auth/oauth/google/link", {}],
        ["/auth/oauth/github/link", { currentPassword: "pw", handoffChallenge: "challenge" }],
      ],
    );
  });

  it("completes and polls a link on the link routes", async () => {
    const { client, calls } = recordingClient();
    const auth = new AuthEndpoint(client as any);
    await auth.completeOAuthLink("google", "state-1", "code-1");
    await auth.pollOAuthLink("google", "verifier-1");
    assert.deepEqual(
      calls.map((call) => [call.url, call.data]),
      [
        ["/auth/oauth/google/link/complete", { state: "state-1", code: "code-1" }],
        ["/auth/oauth/google/link/poll", { verifier: "verifier-1" }],
      ],
    );
  });

  it("removes an auth method by id, with the password in the body", async () => {
    const { client, calls } = recordingClient();
    const auth = new AuthEndpoint(client as any);
    await auth.removeAuthMethod(12, "current-password");
    await auth.removeAuthMethod(13);
    assert.deepEqual(
      calls.map((call) => [call.url, call.data]),
      [
        ["/auth/methods/12/remove", { currentPassword: "current-password" }],
        ["/auth/methods/13/remove", { currentPassword: undefined }],
      ],
    );
  });

  it("lists sign-ins and revokes one or all others", async () => {
    const { client, calls } = recordingClient();
    const auth = new AuthEndpoint(client as any);
    await auth.listSignIns();
    await auth.revokeSignIn("token:abc/1");
    await auth.revokeOtherSignIns();
    assert.deepEqual(
      calls.map((call) => [call.method, call.url]),
      [
        ["GET", "/auth/sign-ins"],
        ["DELETE", "/auth/sign-ins/token%3Aabc%2F1"],
        ["DELETE", "/auth/sign-ins"],
      ],
    );
  });

  it("gives every new account error code a user-facing message", () => {
    for (const code of [
      "email_taken",
      "auth_method_already_linked",
      "auth_method_taken",
      "no_password_method",
      "last_auth_method",
      "auth_method_not_found",
      "sign_in_not_found",
    ] as const) {
      assert.ok(API_ERROR_MESSAGES[code].length > 0, code);
    }
  });
});
