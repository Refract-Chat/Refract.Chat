import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "mocha";
import cors from "cors";
import express from "express";
import { Server } from "socket.io";
import { createCorsOptions } from "../../src/lib/cors";

const webOrigin = "https://refract.example.com";
const desktopOrigin = "refract://app";
const endpoints = ["/api/v1/instance", "/api/socket.io/?EIO=4&transport=polling"];

async function withCorsServer(
  configuredOrigins: string,
  run: (request: (path: string, init?: RequestInit) => Promise<{ response: Response; body: string }>) => Promise<void>,
  wildcardFallback?: string,
) {
  const options = createCorsOptions(configuredOrigins, wildcardFallback);
  const app = express();
  app.use(cors(options));
  app.get("/api/v1/instance", (_request, response) => response.json({ name: "Test instance" }));
  const server = createServer(app);
  const io = new Server(server, { path: "/api/socket.io", cors: options });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await run(async (path, init) => {
      const response = await fetch(`${baseUrl}${path}`, init);
      return { response, body: await response.text() };
    });
  } finally {
    await new Promise<void>((resolve) => io.close(() => resolve()));
  }
}

describe("web and desktop CORS", () => {
  it("allows the desktop to read instance details and start socket polling with a restricted web origin", async () => {
    await withCorsServer(webOrigin, async (request) => {
      for (const path of endpoints) {
        const { response, body } = await request(path, { headers: { Origin: desktopOrigin } });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("access-control-allow-origin"), desktopOrigin);
        assert.match(response.headers.get("vary") ?? "", /\bOrigin\b/i);
        if (path === endpoints[0]) assert.equal(JSON.parse(body).name, "Test instance");
        else assert.match(body, /^0\{"sid":/);
      }
    });
  });

  it("accepts desktop preflights with authentication and JSON headers for HTTP and socket polling", async () => {
    await withCorsServer(webOrigin, async (request) => {
      for (const path of endpoints) {
        const { response } = await request(path, {
          method: "OPTIONS",
          headers: {
            Origin: desktopOrigin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
          },
        });
        assert.equal(response.status, 204);
        assert.equal(response.headers.get("access-control-allow-origin"), desktopOrigin);
        assert.match(response.headers.get("access-control-allow-methods") ?? "", /\bPOST\b/);
        const allowedHeaders = response.headers.get("access-control-allow-headers") ?? "";
        assert.match(allowedHeaders, /\bauthorization\b/i);
        assert.match(allowedHeaders, /\bcontent-type\b/i);
        assert.match(response.headers.get("vary") ?? "", /\bOrigin\b/i);
      }
    });
  });

  it("preserves access for the configured web origin", async () => {
    await withCorsServer(webOrigin, async (request) => {
      for (const path of endpoints) {
        const { response } = await request(path, { headers: { Origin: webOrigin } });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("access-control-allow-origin"), webOrigin);
      }
    });
  });

  it("accepts multiple configured web origins with whitespace and repeated entries", async () => {
    const secondOrigin = "https://chat.example.com";
    await withCorsServer(` ${webOrigin}, ${secondOrigin}, , ${webOrigin}, ${desktopOrigin} `, async (request) => {
      for (const origin of [webOrigin, secondOrigin, desktopOrigin]) {
        for (const path of endpoints) {
          const { response } = await request(path, { headers: { Origin: origin } });
          assert.equal(response.headers.get("access-control-allow-origin"), origin);
        }
      }
    });
  });

  it("does not grant CORS access to unrelated, opaque or lookalike origins", async () => {
    await withCorsServer(webOrigin, async (request) => {
      for (const origin of [
        "https://untrusted.example",
        "https://refract.example.com.evil.test",
        "null",
        "refract://app.evil.test",
        "refract://other",
        "refract://app:1234",
        "https://app",
      ]) {
        for (const path of endpoints) {
          const { response } = await request(path, { headers: { Origin: origin } });
          assert.equal(response.headers.get("access-control-allow-origin"), null, `${path}: ${origin}`);
          assert.match(response.headers.get("vary") ?? "", /\bOrigin\b/i);
        }
      }
    });
  });

  it("leaves requests without an Origin header usable by native and server clients", async () => {
    await withCorsServer(webOrigin, async (request) => {
      for (const path of endpoints) {
        const { response } = await request(path);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("access-control-allow-origin"), null);
      }
    });
  });

  it("preserves wildcard access, including when configured alongside specific origins", async () => {
    for (const configuredOrigins of ["*", ` ${webOrigin}, *, ${desktopOrigin} `]) {
      await withCorsServer(configuredOrigins, async (request) => {
        for (const origin of [desktopOrigin, webOrigin, "https://another.example"]) {
          for (const path of endpoints) {
            const { response } = await request(path, { headers: { Origin: origin } });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get("access-control-allow-origin"), "*");
          }
        }
      });
    }
  });

  it("replaces the wildcard with the fallback origin, keeping listed origins", async () => {
    const listedOrigin = "https://chat.example.com";
    await withCorsServer(
      `${listedOrigin}, *`,
      async (request) => {
        for (const path of endpoints) {
          for (const origin of [webOrigin, listedOrigin, desktopOrigin]) {
            const { response } = await request(path, { headers: { Origin: origin } });
            assert.equal(response.headers.get("access-control-allow-origin"), origin);
          }
          const { response } = await request(path, { headers: { Origin: "https://another.example" } });
          assert.equal(response.headers.get("access-control-allow-origin"), null);
        }
      },
      webOrigin,
    );
  });
});
