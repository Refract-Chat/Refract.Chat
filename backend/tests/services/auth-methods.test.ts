import { describe, it, before, after } from "mocha";
import assert from "node:assert/strict";

import ConfigLibrary from "../../src/lib/config";
import { methodViews, usableMethodCount, type AuthMethodRow } from "../../src/services/auth/methods";

const OFFERED = new Set(["test-provider"]);

const row = (overrides: Partial<AuthMethodRow> & Pick<AuthMethodRow, "id" | "method">): AuthMethodRow => ({
  methodIdent: `${overrides.method}-ident`,
  methodData: null,
  emailVerified: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  ...overrides,
});

describe("sign-in method rules", () => {
  const original = ConfigLibrary.getAuthMethod.bind(ConfigLibrary);
  let emailVerificationRequired = false;

  before(() => {
    (ConfigLibrary as any).getAuthMethod = (key: string) => {
      if (key === "email")
        return { methodKey: "email", enabled: true, verificationRequired: emailVerificationRequired };
      return OFFERED.has(key) ? { methodKey: key, enabled: true } : undefined;
    };
  });

  after(() => {
    (ConfigLibrary as any).getAuthMethod = original;
  });

  it("counts an email sign-in as usable, and a provider only while the instance offers it", () => {
    const rows = [
      row({ id: 1, method: "email" }),
      row({ id: 2, method: "test-provider" }),
      row({ id: 3, method: "retired-provider" }),
    ];
    assert.equal(usableMethodCount(rows), 2);
  });

  it("does not count an unverified email sign-in while verification is required", () => {
    emailVerificationRequired = true;
    try {
      const rows = [row({ id: 1, method: "email", emailVerified: null }), row({ id: 2, method: "test-provider" })];
      assert.equal(usableMethodCount(rows), 1);
      const verified = [row({ id: 1, method: "email", emailVerified: true }), row({ id: 2, method: "test-provider" })];
      assert.equal(usableMethodCount(verified), 2);
    } finally {
      emailVerificationRequired = false;
    }
  });

  it("says a method is removable only while the account keeps a usable one without it", () => {
    const views = methodViews([row({ id: 1, method: "email" }), row({ id: 2, method: "test-provider" })]);
    assert.deepEqual(
      views.map((view) => [view.id, view.removable]),
      [
        [1, true],
        [2, true],
      ],
    );

    const lone = methodViews([row({ id: 2, method: "test-provider" })]);
    assert.equal(lone[0].removable, false);
  });

  it("shows an email method's address, and a provider's email or name, with no secrets", () => {
    const views = methodViews([
      row({ id: 1, method: "email", methodIdent: "owner@example.test", emailVerified: true }),
      row({
        id: 2,
        method: "test-provider",
        methodIdent: "provider-id-123",
        methodData: JSON.stringify({ email: "owner@provider.example.test", name: "Owner" }),
      }),
      row({
        id: 3,
        method: "test-provider",
        methodIdent: "nameless",
        methodData: JSON.stringify({ name: "Only Name" }),
      }),
      row({ id: 4, method: "test-provider", methodIdent: "broken", methodData: "{not json" }),
    ]);
    assert.equal(views[0].label, "owner@example.test");
    assert.equal(views[0].emailVerified, true);
    assert.equal(views[1].label, "owner@provider.example.test");
    assert.equal(views[1].emailVerified, null);
    assert.equal(views[2].label, "Only Name");
    assert.equal(views[3].label, null);
    for (const view of views) {
      assert.equal("methodSecret" in view, false);
      assert.equal("methodData" in view, false);
      assert.equal("resetBlockedTill" in view, false);
    }
  });
});
