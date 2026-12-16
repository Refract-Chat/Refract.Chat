import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeSignIn } from "../../src/lib/signIns.ts";

describe("describeSignIn", () => {
  it("names the mobile app from the client kind it sent, whatever its user agent", () => {
    assert.equal(describeSignIn({ clientKind: "mobile", userAgent: "okhttp/4" }), "Mobile app");
  });

  it("does not guess a device that recorded nothing", () => {
    assert.equal(describeSignIn({ clientKind: null, userAgent: null }), "Unknown device");
    assert.equal(describeSignIn({ clientKind: "desktop", userAgent: "" }), "Unknown device");
  });

  it("reads browsers and their systems from the user agent", () => {
    const chrome = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
    assert.equal(describeSignIn({ clientKind: "desktop", userAgent: chrome }), "Chrome on Linux");
    const edge = "Mozilla/5.0 (Windows NT 10.0; Win64) Chrome/126.0 Safari/537.36 Edg/126.0";
    assert.equal(describeSignIn({ clientKind: "desktop", userAgent: edge }), "Edge on Windows");
    const safari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15";
    assert.equal(describeSignIn({ clientKind: "desktop", userAgent: safari }), "Safari on macOS");
  });

  it("names the desktop app before the browser it is built on", () => {
    const electron = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/126.0 Electron/31.0 Safari/537.36";
    assert.equal(describeSignIn({ clientKind: "desktop", userAgent: electron }), "Desktop app on Windows");
  });

  it("falls back to the browser's name when no system is recognised", () => {
    assert.equal(describeSignIn({ clientKind: "desktop", userAgent: "curl/8.0" }), "Browser");
  });
});
