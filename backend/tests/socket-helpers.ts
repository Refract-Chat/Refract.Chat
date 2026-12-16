import { Server as SocketIOServer } from "socket.io";
import { io as ioClient, Socket as ClientSocket } from "socket.io-client";
import { SocketEventType } from "@refract-chat/sdk";

import { createTestServer, createTestUser } from "./helpers";
import ServerService from "../src/services/server";
import ServerMemberService from "../src/services/serverMember";

// Leave headroom for shared CI runners while keeping a missing event bounded
// and identifiable before Mocha's 15-second test-body limit.
const SOCKET_WAIT_TIMEOUT_MS = 10_000;

export interface SocketUser {
  id: number;
  guid: string;
  username: string;
  token: string;
  socket: ClientSocket;
}

export interface SocketTestEnv {
  baseUrl: string;
  socketUrl: string;
  io: SocketIOServer;
  httpServer: any;
  users: SocketUser[];
  createdServer: any;
  cleanup: () => Promise<void>;
}

const connectSocket = (socketUrl: string, token: string, userId: number): Promise<ClientSocket> => {
  return new Promise((resolve, reject) => {
    const socket = ioClient(socketUrl, {
      path: "/api/socket.io",
      autoConnect: false,
      reconnection: false,
      auth: { token },
    });

    const cleanup = () => {
      clearTimeout(timeout);
      socket.off(SocketEventType.USER_STATUS, onStatus);
      socket.off("connect_error", onError);
    };
    const timeout = setTimeout(() => {
      cleanup();
      socket.disconnect();
      reject(new Error("socket connection timeout"));
    }, SOCKET_WAIT_TIMEOUT_MS);

    // wait for the USER_STATUS event to confirm the socket is connected and authenticated
    const onStatus = (status: { userId: number }) => {
      if (status.userId === userId) {
        cleanup();
        resolve(socket);
      }
    };

    const onError = (error: Error) => {
      cleanup();
      socket.disconnect();
      reject(error);
    };
    socket.on(SocketEventType.USER_STATUS, onStatus);
    socket.once("connect_error", onError);
    socket.connect();
  });
};

export const setupSocketTest = async (userCount: number = 2): Promise<SocketTestEnv> => {
  const { baseUrl, socketUrl, io, httpServer } = await createTestServer();

  const users: SocketUser[] = [];
  const cleanup = async () => {
    for (const user of users) user.socket.disconnect();
    // Socket.IO closes its HTTP server too; await that once. Pending server-side
    // disconnect handlers are drained by the root hook before resetting data.
    await new Promise<void>((resolve) => io.close(() => resolve()));
  };

  try {
    for (let i = 0; i < userCount; i++) {
      // use unique email per test instance to guarantee fresh users
      const user = await createTestUser(`socktest${i}_${Date.now()}_${Math.random()}@example.org`);
      const socket = await connectSocket(socketUrl, user.token, user.id);
      users.push({
        id: user.id,
        guid: user.guid,
        username: user.username,
        token: user.token,
        socket,
      });
    }

    // create new server
    const createdServer = await ServerService.create({
      name: "Test Server" + Date.now(),
      description: "Server for testing",
      createdBy: users[0].id,
    });

    // add other users as members
    for (let i = 1; i < users.length; i++) {
      await ServerMemberService.addMember(createdServer.server.id, users[i].id);
      // await ServerMemberService.assignRoleToMember(createdServer.server.id, users[i].id, createdServer.roles.member.id);
    }

    return { baseUrl, socketUrl, io, httpServer, users, createdServer, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
};

export const waitForEvent = (
  socket: ClientSocket,
  eventName: string,
  timeout = SOCKET_WAIT_TIMEOUT_MS,
): Promise<any> => {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`timeout waiting for event: ${eventName}`));
    }, timeout);

    const onEvent = (data: any) => {
      clearTimeout(timer);
      resolve(data);
    };
    socket.once(eventName, onEvent);
  });
};

export const emitWithCallback = (
  socket: ClientSocket,
  eventName: string,
  data: any,
  timeout = SOCKET_WAIT_TIMEOUT_MS,
): Promise<any> => {
  return new Promise((resolve, reject) => {
    // Socket.IO removes a timed-out acknowledgement from its registry too.
    socket.timeout(timeout).emit(eventName, data, (error: Error | null, response: any) => {
      if (error) reject(new Error(`timeout waiting for callback on: ${eventName}`, { cause: error }));
      else resolve(response);
    });
  });
};

export const waitForAnyEvent = (
  socket: ClientSocket,
  eventNames: string[],
  timeout = SOCKET_WAIT_TIMEOUT_MS,
): Promise<{ event: string; data: any }> => {
  return new Promise((resolve, reject) => {
    const listeners = new Map<string, (data: any) => void>();
    const cleanup = () => listeners.forEach((listener, event) => socket.off(event, listener));
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout waiting for events: ${eventNames.join(", ")}`));
    }, timeout);

    new Set(eventNames).forEach((eventName) => {
      const onEvent = (data: any) => {
        clearTimeout(timer);
        cleanup();
        resolve({ event: eventName, data });
      };
      listeners.set(eventName, onEvent);
      socket.once(eventName, onEvent);
    });
  });
};

export const waitForMultipleEvents = (
  socket: ClientSocket,
  eventName: string,
  count: number,
  timeout = SOCKET_WAIT_TIMEOUT_MS,
): Promise<any[]> => {
  return new Promise((resolve, reject) => {
    const events: any[] = [];
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`timeout waiting for ${count} ${eventName} events (got ${events.length})`));
    }, timeout);

    const onEvent = (data: any) => {
      events.push(data);
      if (events.length === count) {
        clearTimeout(timer);
        socket.off(eventName, onEvent);
        resolve(events);
      }
    };
    socket.on(eventName, onEvent);
  });
};

export const waitForEventWithPredicate = (
  socket: ClientSocket,
  eventName: string,
  predicate: (data: any) => boolean,
  timeout = SOCKET_WAIT_TIMEOUT_MS,
): Promise<any> => {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`timeout waiting for ${eventName} with matching predicate`));
    }, timeout);

    const onEvent = (data: any) => {
      if (predicate(data)) {
        clearTimeout(timer);
        socket.off(eventName, onEvent);
        resolve(data);
      }
    };
    socket.on(eventName, onEvent);
  });
};

export class SocketEventLog {
  private events: Array<{ event: string; data: any; time: number }> = [];

  constructor(socket: ClientSocket) {
    const onevent = (socket as any).onevent.bind(socket);
    (socket as any).onevent = (packet: any) => {
      if (packet.data && packet.data.length > 0) {
        this.events.push({
          event: packet.data[0],
          data: packet.data[1],
          time: Date.now(),
        });
      }
      return onevent(packet);
    };
  }

  getEvents() {
    return [...this.events];
  }

  getEventsByName(name: string) {
    return this.events.filter((e) => e.event.includes(name));
  }

  print() {
    console.log("\n=== Socket Events ===");
    this.events.forEach((e, i) => {
      console.log(`${i + 1}. ${e.event}`);
      if (e.data) console.log(`   ${JSON.stringify(e.data)}`);
    });
    console.log("====================\n");
  }

  clear() {
    this.events = [];
  }
}
