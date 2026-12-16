import assert from "node:assert/strict";
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from "axios";
import { describe, it } from "mocha";

import { RESTClient } from "../src/client";
import { isSessionRejected } from "../src/token";

describe("isSessionRejected", () => {
  it("is true only when the instance refused the sign-in", () => {
    for (const code of ["invalid_refresh_token", "invalid_or_expired_token", "account_denied", "account_pending"])
      assert.equal(isSessionRejected({ response: { status: 401, data: { code } } }), true, code);
    assert.equal(isSessionRejected(new AxiosError("Network Error", "ERR_NETWORK")), false);
    assert.equal(isSessionRejected({ response: { status: 500, data: {} } }), false);
    assert.equal(isSessionRejected({ response: { status: 429, data: {} } }), false);
  });
});

describe("RESTClient session recovery", () => {
  it("binds a request to the account that made it before a synchronous account switch", async () => {
    const { rest, seen } = client(() => 200);
    const pending = rest.post("/message", { content: "first account's message" });
    rest.clearToken();
    rest.setToken("second-account");
    await pending;
    assert.deepEqual(seen, ["Bearer old"]);
  });
  for (const change of ["sign-out", "instance"] as const) {
    it(`does not replay an old request after ${change} during renewal`, async () => {
      const { rest, seen } = client(() => 401);
      rest.setUnauthorizedHandler(async () => {
        if (change === "sign-out") rest.clearToken();
        else rest.setBaseURL("https://second/api/v1");
        rest.setToken("replacement");
        return "replacement";
      });
      await assert.rejects(rest.post("/message", { content: "belongs to the old session" }));
      assert.equal(seen.length, 1);
    });
  }
  const client = (answer: (config: InternalAxiosRequestConfig, attempt: number) => number) => {
    const rest = new RESTClient();
    const seen: unknown[] = [];
    const adapter: AxiosAdapter = async (config) => {
      seen.push(config.headers.Authorization);
      const status = answer(config, seen.length);
      const response = {
        data: { ok: status === 200, code: "unauthorized" },
        status,
        statusText: "",
        headers: {},
        config,
      };
      if (status === 200) return response;
      throw new AxiosError("failed", "ERR_BAD_REQUEST", config, undefined, response);
    };
    (rest as any).client.defaults.adapter = adapter;
    rest.setToken("old");
    return { rest, seen };
  };

  it("repeats a refused request once with the renewed token", async () => {
    const { rest, seen } = client((_config, attempt) => (attempt === 1 ? 401 : 200));
    rest.setUnauthorizedHandler(async () => "new");
    await rest.get("/users");
    assert.deepEqual(seen, ["Bearer old", "Bearer new"]);
  });

  it("repeats a request refused after a renewal with the renewed token, not another renewal", async () => {
    const rest = new RESTClient();
    const seen: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const adapter: AxiosAdapter = async (config) => {
      const sent = String(config.headers.Authorization);
      seen.push(`${config.url} ${sent}`);
      // sent with the old token, but answered only once the other request's renewal is done
      if (config.url === "/late" && sent === "Bearer old") await held;
      const status = sent === "Bearer old" ? 401 : 200;
      const response = { data: { code: "unauthorized" }, status, statusText: "", headers: {}, config };
      if (status === 200) return response;
      throw new AxiosError("failed", "ERR_BAD_REQUEST", config, undefined, response);
    };
    (rest as any).client.defaults.adapter = adapter;
    rest.setToken("old");
    let renewals = 0;
    rest.setUnauthorizedHandler(async () => {
      renewals += 1;
      rest.setToken("new");
      return "new";
    });

    const late = rest.get("/late");
    await rest.get("/users");
    release();
    await late;
    assert.equal(renewals, 1);
    assert.deepEqual(seen, ["/late Bearer old", "/users Bearer old", "/users Bearer new", "/late Bearer new"]);
  });

  it("gives up after one retry, without a token, and on auth routes", async () => {
    let renewals = 0;
    const renew = async () => {
      renewals += 1;
      return "new";
    };
    const refused = client(() => 401);
    refused.rest.setUnauthorizedHandler(renew);
    await assert.rejects(refused.rest.get("/users"));
    assert.equal(renewals, 1);
    assert.equal(refused.seen.length, 2);

    renewals = 0;
    await assert.rejects(refused.rest.post("/auth/email/refresh", {}));
    assert.equal(renewals, 0);

    const none = client(() => 401);
    none.rest.setUnauthorizedHandler(async () => null);
    await assert.rejects(none.rest.get("/users"));
    assert.equal(none.seen.length, 1);
  });
});
