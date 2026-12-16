import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "mocha";

describe("configured reverse proxy client addresses", () => {
  it("prefers Traefik's X-Real-IP only for trusted peers, for HTTP and socket address resolution", function () {
    // The child loads the middleware's whole import graph (services, models) through tsx:
    // about a second with a warm transpile cache, but past 10 s cold or on a busy CI runner.
    // The limit only catches a hang, so it does not measure how fast the host is.
    this.timeout(150_000);
    // Configuration is read at module load. A child process exercises the real
    // configured middleware without changing the parent suite's trust settings.
    const result = spawnSync(
      process.execPath,
      [
        "--require",
        "tsx/cjs",
        "--eval",
        `
          const { trustProxyMiddleware, forwardedClientHeader, resolveClientIp } = require("./src/middleware/security");
          const headers = { "x-real-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.8" };
          const httpAddress = (remoteAddress, suppliedHeaders = headers) => {
            const request = {
              socket: { remoteAddress },
              app: { set: () => {} },
              get: name => suppliedHeaders[name.toLowerCase()],
            };
            let continued = false;
            trustProxyMiddleware(request, {}, () => { continued = true; });
            if (!continued) throw new Error("Client-address middleware did not continue the request");
            return request.clientIp;
          };
          const socketAddress = remoteAddress => resolveClientIp(
            remoteAddress, forwardedClientHeader(name => headers[name]),
          );
          const addresses = {
            trustedHttp: httpAddress("::ffff:10.5.0.5"),
            trustedSocket: socketAddress("10.5.0.5"),
            directHttp: httpAddress("198.18.0.8"),
            directSocket: socketAddress("198.18.0.8"),
            invalidHeader: httpAddress("10.5.0.5", { "x-real-ip": "invalid", "x-forwarded-for": "198.51.100.8" }),
          };
          process.stdout.write("proxy-result:" + JSON.stringify(addresses));
        `,
      ],
      {
        encoding: "utf8",
        timeout: 120_000,
        env: {
          ...process.env,
          TRUST_PROXY: "true",
          TRUST_PROXY_HEADER: "X-Real-IP",
          TRUST_PROXY_IPS: "10.5.0.0/24",
        },
      },
    );
    assert.equal(result.error, undefined, result.error?.message ?? "Client-address child process failed");
    assert.equal(result.status, 0, result.stderr);
    const payload = result.stdout.split("proxy-result:")[1];
    assert.ok(payload, "the configured middleware must produce its address results");
    assert.deepEqual(JSON.parse(payload), {
      trustedHttp: "203.0.113.7",
      trustedSocket: "203.0.113.7",
      directHttp: "198.18.0.8",
      directSocket: "198.18.0.8",
      invalidHeader: "10.5.0.5",
    });
  });
});
