import assert from "node:assert/strict";
import { test } from "node:test";
import type { Room } from "livekit-client";
import { entranceSoundActivity, soundboardClipActivity } from "../../src/lib/entranceSoundActivity.ts";

test("intro activity is room-specific and an old clip cannot clear a newer clip for the same person", () => {
  const firstRoom = {} as Room;
  const secondRoom = {} as Room;
  const stopFirst = entranceSoundActivity.start(firstRoom, "peer");
  const stopReplacement = entranceSoundActivity.start(firstRoom, "peer");
  const stopOther = entranceSoundActivity.start(secondRoom, "peer");
  stopFirst();
  stopFirst();
  assert.deepEqual([...entranceSoundActivity.playingIn(firstRoom)], ["peer"]);
  stopReplacement();
  assert.equal(entranceSoundActivity.playingIn(firstRoom).size, 0);
  assert.deepEqual([...entranceSoundActivity.playingIn(secondRoom)], ["peer"]);
  stopOther();
  assert.equal(entranceSoundActivity.playingIn(secondRoom).size, 0);
});

test("intro snapshots stay stable between updates and notify subscribers only on actual lifecycle changes", () => {
  const room = {} as Room;
  let updates = 0;
  const unsubscribe = entranceSoundActivity.subscribe(() => updates++);
  const idle = entranceSoundActivity.playingIn(room);
  assert.equal(entranceSoundActivity.playingIn(room), idle);
  assert.equal(entranceSoundActivity.playingIn(undefined), idle);
  const stop = entranceSoundActivity.start(room, "peer");
  const active = entranceSoundActivity.playingIn(room);
  assert.notEqual(active, idle);
  assert.equal(entranceSoundActivity.playingIn(room), active);
  assert.equal(updates, 1);
  stop();
  assert.equal(updates, 2);
  stop();
  assert.equal(updates, 2);
  unsubscribe();
  const afterUnsubscribe = entranceSoundActivity.start(room, "other");
  afterUnsubscribe();
  assert.equal(updates, 2);
});

test("a phone's soundboard clip is activity of its own, never read as an entrance", () => {
  const room = {} as Room;
  let updates = 0;
  const unsubscribe = entranceSoundActivity.subscribe(() => updates++);
  const stopClip = soundboardClipActivity.start(room, "phone");
  assert.deepEqual([...soundboardClipActivity.playingIn(room)], ["phone"]);
  assert.equal(entranceSoundActivity.playingIn(room).size, 0);
  assert.equal(updates, 0);
  const stopEntrance = entranceSoundActivity.start(room, "desk");
  assert.deepEqual([...soundboardClipActivity.playingIn(room)], ["phone"]);
  stopClip();
  assert.equal(soundboardClipActivity.playingIn(room).size, 0);
  assert.deepEqual([...entranceSoundActivity.playingIn(room)], ["desk"]);
  stopEntrance();
  unsubscribe();
});
