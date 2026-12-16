import crypto from "node:crypto";
import { Server } from "socket.io";
import { createClient } from "redis";
import { createAdapter } from "@socket.io/redis-adapter";
import { REDIS_URL } from "../lib/const";
import { appLogger } from "../middleware/logging";
import SocketService from "./socket";

/** Redis is trusted infrastructure; a disconnected worker must stop serving live sessions. */
export async function configureSocketCluster(io: Server, key?: string): Promise<() => Promise<void>> {
  const publisher = createClient({ url: REDIS_URL });
  const subscriber = publisher.duplicate();
  const failClosed = () => io.local.disconnectSockets(true);
  for (const client of [publisher, subscriber]) {
    client.on("error", () => {
      appLogger.error("Socket cluster Redis connection failed; disconnecting local sessions.");
      failClosed();
    });
    client.on("reconnecting", failClosed);
    client.on("end", failClosed);
  }
  await Promise.all([publisher.connect(), subscriber.connect()]);
  const namespace =
    key ??
    `refract:${crypto
      .createHash("sha256")
      .update(REDIS_URL ?? "redis://localhost:6379")
      .digest("hex")
      .slice(0, 16)}`;
  io.adapter(createAdapter(publisher, subscriber, { key: namespace, publishOnSpecificResponseChannel: true }));
  io.use((_socket, next) => {
    if (!publisher.isReady || !subscriber.isReady) return next(new Error("service_unavailable"));
    next();
  });
  return async () => {
    await Promise.all(
      [publisher, subscriber].map(async (client) => {
        if (client.isOpen) await client.quit();
      }),
    );
  };
}

/**
 * A socket.io server with no clients of its own, for workers that announce
 * what they do (federation's inbox and outbox, the daily prune). It joins the
 * cluster through Redis as the API servers do, so it reaches their clients and
 * can ask them who is connected, and SocketService works through it unchanged.
 */
export async function createHeadlessIO(): Promise<Server> {
  const io = new Server();
  await configureSocketCluster(io);
  SocketService.setIO(io);
  return io;
}
