import assert from "node:assert/strict";
import { createServer } from "node:http";
import { getDefaultResultOrder, setDefaultResultOrder } from "node:dns";
import { getDefaultAutoSelectFamily, setDefaultAutoSelectFamily, type AddressInfo } from "node:net";
import { fetchBeamProvider } from "../../src/services/beamProvider";

describe("Beam provider transport", () => {
  it("reaches an IPv4-only server even when Node prefers IPv6, without changing global settings", async () => {
    const order = getDefaultResultOrder();
    const auto = getDefaultAutoSelectFamily();
    const server = createServer((_request, response) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ success: true }));
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      setDefaultResultOrder("ipv6first");
      setDefaultAutoSelectFamily(false);
      const port = (server.address() as AddressInfo).port;
      const response = await fetchBeamProvider(`http://localhost:${port}/`, { signal: AbortSignal.timeout(2000) });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { success: true });
      assert.equal(getDefaultResultOrder(), "ipv6first");
      assert.equal(getDefaultAutoSelectFamily(), false);
    } finally {
      setDefaultResultOrder(order);
      setDefaultAutoSelectFamily(auto);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("preserves caller cancellation", async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      fetchBeamProvider("http://localhost:1/", { signal: controller.signal }),
      (error: Error) => error.name === "AbortError",
    );
  });
});
