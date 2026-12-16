import assert from "node:assert/strict";
import { after, before, describe, it } from "mocha";
import { io as connect, type Socket } from "socket.io-client";
import { JSON_PAYLOAD_LIMIT_BYTES } from "@refract-chat/sdk";
import { createTestServer, createTestUser } from "../helpers";

describe("socket payload size", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let client: Socket | undefined;
  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    client?.disconnect();
    env.io.close();
    env.httpServer.close();
  });

  it("disconnects an oversized JSON event before application handlers see it", async () => {
    const user = await createTestUser("payload-limit@example.test");
    let received = false;
    env.io.on("connection", (socket) =>
      socket.on("size-probe", () => {
        received = true;
      }),
    );
    client = connect(env.socketUrl, {
      path: "/api/socket.io",
      transports: ["websocket"],
      reconnection: false,
      auth: { token: user.token },
      autoConnect: false,
    });
    await new Promise<void>((resolve, reject) => {
      client!.once("connect", resolve);
      client!.once("connect_error", reject);
      client!.connect();
    });
    const disconnected = new Promise<void>((resolve) => client!.once("disconnect", () => resolve()));
    client.emit("size-probe", { text: "x".repeat(JSON_PAYLOAD_LIMIT_BYTES) });
    await disconnected;
    assert.equal(client.connected, false);
    assert.equal(received, false);
  });
});
