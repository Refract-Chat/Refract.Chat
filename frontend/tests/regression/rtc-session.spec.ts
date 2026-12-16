import { expect, test } from "./test";
import { RtcSessionController, type RtcSession } from "@refract-chat/sdk";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
type Audio = { stop(): void };
function room(name: string, calls: string[]): RtcSession<string, Audio> {
  return {
    value: name,
    prepare: async () => {
      calls.push(`${name}:prepare`);
    },
    connect: async () => {
      calls.push(`${name}:connect`);
    },
    authorize: async () => {
      calls.push(`${name}:authorize`);
    },
    captureMicrophone: async () => ({ stop: () => calls.push(`${name}:stop-track`) }),
    publishMicrophone: async () => {
      calls.push(`${name}:publish`);
    },
    disconnect: async () => {
      calls.push(`${name}:disconnect`);
    },
    dispose: () => {
      calls.push(`${name}:dispose`);
    },
  };
}

test("switch waits for teardown and a cancelled connection never publishes", async () => {
  const calls: string[] = [],
    errors: unknown[] = [];
  const controller = new RtcSessionController<string, Audio>(
    () => {},
    (error) => errors.push(error),
  );
  const connecting = deferred(),
    connectStarted = deferred(),
    disconnectStarted = deferred(),
    disconnected = deferred();
  const first = room("first", calls);
  first.connect = () => {
    calls.push("first:connect");
    connectStarted.resolve();
    return connecting.promise;
  };
  first.disconnect = async () => {
    calls.push("first:disconnect");
    disconnectStarted.resolve();
    await disconnected.promise;
  };
  const old = controller.start(() => first);
  // Hold the real connection boundary, rather than racing cancellation against
  // prepare() and accidentally testing a session that never tried to connect.
  await connectStarted.promise;
  const next = controller.start(() => {
    calls.push("next:create");
    return room("next", calls);
  });
  await disconnectStarted.promise;
  expect(calls).not.toContain("next:create");
  connecting.reject(new Error("Client initiated disconnect"));
  await old;
  // Settling the cancelled connection cannot release the teardown barrier.
  expect(calls).not.toContain("next:create");
  disconnected.resolve();
  await next;
  expect(calls).toEqual([
    "first:prepare",
    "first:connect",
    "first:disconnect",
    "first:dispose",
    "next:create",
    "next:prepare",
    "next:connect",
    "next:authorize",
    "next:publish",
  ]);
  expect(errors).toEqual([]);
  controller.stop();
});

test("a microphone captured after leaving is stopped rather than published", async () => {
  const calls: string[] = [];
  const capture = deferred<Audio>();
  const session = room("old", calls);
  session.captureMicrophone = () => {
    calls.push("capture");
    return capture.promise;
  };
  const controller = new RtcSessionController<string, Audio>(
    () => {},
    (error) => {
      throw error;
    },
  );
  const pending = controller.start(() => session);
  await expect.poll(() => calls.includes("capture")).toBe(true);
  controller.stop();
  capture.resolve({ stop: () => calls.push("stopped") });
  await pending;
  expect(calls).toContain("stopped");
  expect(calls).not.toContain("old:publish");
});

test("microphone capture waits for authorization and leaving cancels publication", async () => {
  const calls: string[] = [],
    errors: unknown[] = [];
  const authorization = deferred();
  const session = room("restricted", calls);
  session.authorize = () => {
    calls.push("authorizing");
    return authorization.promise;
  };
  session.captureMicrophone = async () => {
    calls.push("capture");
    return { stop() {} };
  };
  const controller = new RtcSessionController<string, Audio>(
    () => {},
    (error) => errors.push(error),
  );
  const pending = controller.start(() => session);
  await expect.poll(() => calls.includes("authorizing")).toBe(true);
  expect(calls).not.toContain("capture");
  controller.stop();
  authorization.resolve();
  await pending;
  expect(calls).not.toContain("capture");
  expect(calls).not.toContain("restricted:publish");
  expect(errors).toEqual([]);
});

test("Strict Mode setup cleanup setup creates only the surviving session", async () => {
  const calls: string[] = [],
    errors: unknown[] = [];
  const controller = new RtcSessionController<string, Audio>(
    () => {},
    (error) => errors.push(error),
  );
  const obsolete = controller.start(() => room("obsolete", calls));
  controller.stop();
  await controller.start(() => room("current", calls));
  await obsolete;
  expect(calls.some((call) => call.startsWith("obsolete:"))).toBe(false);
  expect(calls.filter((call) => call === "current:publish")).toHaveLength(1);
  const bad = room("failed", calls);
  bad.prepare = async () => {
    throw new Error("Encryption setup failed");
  };
  await controller.start(() => bad);
  expect(errors).toHaveLength(1);
  expect(calls).not.toContain("failed:connect");
});
