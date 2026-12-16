import assert from "node:assert/strict";
import test from "node:test";
import {
  acquireMicPreviewPlayback,
  getMicPreviewPlayback,
  subscribeMicPreviewPlayback,
} from "../../src/lib/micMonitoring.ts";
import { microphoneFailureMessage } from "../../src/lib/microphoneFailure.ts";

test("a microphone that will not open says why, and that the call went on muted when joining", () => {
  const failure = (name: string) => Object.assign(new Error("refused"), { name });
  assert.equal(
    microphoneFailureMessage(failure("NotFoundError"), true),
    "No microphone was found, so you joined muted",
  );
  assert.equal(
    microphoneFailureMessage(failure("OverconstrainedError"), true),
    "No microphone was found, so you joined muted",
  );
  assert.match(microphoneFailureMessage(failure("NotAllowedError"), true), /isn't allowed, so you joined muted$/);
  assert.match(
    microphoneFailureMessage(failure("NotReadableError"), true),
    /in use by another app, so you joined muted$/,
  );
  assert.match(microphoneFailureMessage("not an error", true), /couldn't be turned on, so you joined muted$/);
  // an unmute that did nothing: the reason alone
  assert.equal(microphoneFailureMessage(failure("NotFoundError")), "No microphone was found");
  assert.equal(microphoneFailureMessage(failure("NotAllowedError")), "Allow microphone access to unmute");
  assert.equal(microphoneFailureMessage(failure("AbortError")), "Your microphone couldn't be turned on");
});

test("overlapping previews release their own playback claims exactly once", () => {
  let notifications = 0;
  const unsubscribe = subscribeMicPreviewPlayback(() => notifications++);
  assert.equal(getMicPreviewPlayback(), false);
  const releaseFirst = acquireMicPreviewPlayback();
  const releaseSecond = acquireMicPreviewPlayback();
  assert.equal(getMicPreviewPlayback(), true);
  releaseFirst();
  releaseFirst();
  assert.equal(getMicPreviewPlayback(), true);
  releaseSecond();
  assert.equal(getMicPreviewPlayback(), false);
  assert.equal(notifications, 4);
  unsubscribe();
  acquireMicPreviewPlayback()();
  assert.equal(notifications, 4);
});
