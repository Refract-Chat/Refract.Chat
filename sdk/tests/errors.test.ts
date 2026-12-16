import { describe, it } from "mocha";
import assert from "node:assert/strict";
import { AxiosError } from "axios";
import { toApiErrorResponse } from "../src/types/errors.js";

describe("API error normalization", () => {
  it("reports request timeouts as recoverable connection failures", () => {
    for (const code of ["ECONNABORTED", "ETIMEDOUT"]) {
      const result = toApiErrorResponse(new AxiosError("timeout", code));
      assert.equal(result.code, "network_error");
      assert.match(result.message!, /too long to respond/);
      assert.deepEqual(toApiErrorResponse(result), result);
    }
  });
  it("preserves a banned-user explanation inside an Axios 403", () => {
    const error = new AxiosError("Request failed with status code 403", "ERR_BAD_REQUEST", undefined, undefined, {
      status: 403,
      statusText: "Forbidden",
      headers: {},
      config: {} as any,
      data: { success: false, error: { code: "user_banned", message: "Lift the ban before inviting this user." } },
    });
    assert.deepEqual(toApiErrorResponse(error), {
      code: "user_banned",
      message: "Lift the ban before inviting this user.",
    });
  });
  it("supplies actionable defaults for bare errors and legacy HTTP failures", () => {
    assert.match(toApiErrorResponse({ code: "user_banned" }).message!, /lift the ban/i);
    assert.equal(toApiErrorResponse({ response: { status: 403 } }).code, "insufficient_permissions");
    assert.equal(toApiErrorResponse({ response: { status: 429 } }).code, "rate_limited");
  });
  it("does not display internal exception messages or Axios transport codes", () => {
    const result = toApiErrorResponse(new Error("database password=secret"));
    assert.equal(result.code, "internal_server_error");
    assert.doesNotMatch(result.message!, /password|secret/);
  });
  it("distinguishes browser network failures and preserves them through repeated normalization", () => {
    const result = toApiErrorResponse(new AxiosError("Network Error", "ERR_NETWORK"));
    assert.equal(result.code, "network_error");
    assert.match(result.message!, /connection and browser request-blocking/i);
    assert.deepEqual(toApiErrorResponse(result), result);
  });
  it("keeps HTTP server failures separate from browser network failures", () => {
    const error = new AxiosError("Request failed", "ERR_NETWORK", undefined, undefined, {
      status: 500,
      statusText: "Internal Server Error",
      headers: {},
      config: {} as any,
      data: {},
    });
    assert.equal(toApiErrorResponse(error).code, "internal_server_error");
  });
});
