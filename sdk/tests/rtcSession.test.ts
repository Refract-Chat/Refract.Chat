import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { RtcSessionController, type RtcSession } from "../src/rtcSession";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

const tick = () => new Promise<void>((done) => setImmediate(done));

function session(value: string, steps: string[]): RtcSession<string, { stop(): void }> {
  return {
    value,
    prepare: async () => {
      steps.push(`${value}:prepare`);
    },
    connect: async () => {
      steps.push(`${value}:connect`);
    },
    authorize: async () => {
      steps.push(`${value}:authorize`);
    },
    captureMicrophone: async () => null,
    publishMicrophone: async () => {},
    disconnect: async () => {
      steps.push(`${value}:disconnect`);
    },
    dispose: () => {
      steps.push(`${value}:dispose`);
    },
  };
}

describe("RTC session handoff", () => {
  it("stops a microphone whose publication finishes after leaving", async () => {
    const steps: string[] = [];
    const publishing = deferred();
    const started = deferred();
    let stops = 0;
    const first = session("first", steps);
    first.captureMicrophone = async () => ({
      stop: () => {
        stops++;
      },
    });
    first.publishMicrophone = async () => {
      started.resolve();
      await publishing.promise;
    };
    const controller = new RtcSessionController<string, { stop(): void }>(() => {}, assert.fail);
    const pending = controller.start(() => first);
    await started.promise;
    controller.stop();
    publishing.resolve();
    await pending;
    assert.equal(stops, 1);
  });
  it("does not report old teardown failures as failures of the replacement call", async () => {
    const steps: string[] = [],
      errors: unknown[] = [],
      cleanupErrors: unknown[] = [];
    const controller = new RtcSessionController<string, { stop(): void }>(
      () => {},
      (error) => errors.push(error),
      (error) => cleanupErrors.push(error),
    );
    const first = session("first", steps);
    first.disconnect = async () => {
      throw new Error("old transport already closed");
    };
    await controller.start(() => first);
    await controller.start(() => session("next", steps));
    assert.deepEqual(errors, []);
    assert.equal(cleanupErrors.length, 1);
    assert.ok(steps.includes("first:dispose"));
    assert.ok(steps.includes("next:authorize"));
    controller.stop();
    await tick();
  });
  it("waits for native audio disposal before preparing the next call", async () => {
    const steps: string[] = [];
    const disposal = deferred();
    const controller = new RtcSessionController<string, { stop(): void }>(() => {}, assert.fail);
    const first = session("first", steps);
    first.dispose = async () => {
      steps.push("first:disposing");
      await disposal.promise;
      steps.push("first:disposed");
    };
    await controller.start(() => first);
    const next = controller.start(() => session("next", steps));
    await tick();
    assert.ok(steps.includes("first:disposing"));
    assert.ok(!steps.includes("next:prepare"));
    disposal.resolve();
    await next;
    assert.ok(steps.indexOf("first:disposed") < steps.indexOf("next:prepare"));
    controller.stop();
    await tick();
  });

  it("stays in the call, publishing nothing, when the microphone cannot be opened", async () => {
    const steps: string[] = [];
    const sessions: (string | null)[] = [];
    const controller = new RtcSessionController<string, { stop(): void }>((value) => sessions.push(value), assert.fail);
    const call = session("call", steps);
    const missing = Object.assign(new Error("Requested device not found"), { name: "NotFoundError" });
    call.captureMicrophone = async () => {
      throw missing;
    };
    call.microphoneUnavailable = (error) => {
      steps.push(`call:no-microphone:${(error as Error).name}`);
    };
    call.publishMicrophone = async () => {
      steps.push("call:publish");
    };
    await controller.start(() => call);
    assert.deepEqual(steps, ["call:prepare", "call:connect", "call:authorize", "call:no-microphone:NotFoundError"]);
    // the session it announced is still the one in use: nothing tore it down
    assert.equal(sessions.at(-1), "call");
    controller.stop();
    await tick();
    assert.deepEqual(steps.slice(-2), ["call:disconnect", "call:dispose"]);
  });

  it("still ends a call whose microphone opened but could not be published", async () => {
    const steps: string[] = [];
    const errors: unknown[] = [];
    const controller = new RtcSessionController<string, { stop(): void }>(
      () => {},
      (error) => errors.push(error),
    );
    const call = session("call", steps);
    call.captureMicrophone = async () => ({ stop: () => steps.push("call:stop-track") });
    call.publishMicrophone = async () => {
      throw new Error("publish refused");
    };
    await controller.start(() => call);
    await tick();
    assert.equal((errors[0] as Error).message, "publish refused");
    assert.ok(steps.includes("call:stop-track"));
    assert.ok(steps.includes("call:disconnect"));
  });

  it("cancels a queued join while an earlier call is releasing audio", async () => {
    const steps: string[] = [];
    const disposal = deferred();
    const controller = new RtcSessionController<string, { stop(): void }>(() => {}, assert.fail);
    const first = session("first", steps);
    first.dispose = () => disposal.promise;
    await controller.start(() => first);
    const obsolete = controller.start(() => session("obsolete", steps));
    await tick();
    const latest = controller.start(() => session("latest", steps));
    disposal.resolve();
    await Promise.all([obsolete, latest]);
    assert.ok(!steps.includes("obsolete:prepare"));
    assert.ok(steps.includes("latest:connect"));
    controller.stop();
    await tick();
  });
});
