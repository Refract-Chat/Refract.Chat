import assert from "node:assert/strict";
import { test } from "node:test";
import { api, SocketEventType, type ISoundboardSoundsResponse } from "@refract-chat/sdk";
import { soundboardStore } from "../../src/lib/stores/soundboardStore.ts";

test("soundboard categories follow socket changes and cannot be restored by an older fetch", async (t) => {
  const list = api.soundboard.list;
  t.after(() => {
    api.soundboard.list = list;
    soundboardStore.clear();
  });
  soundboardStore.clear();
  let answer!: (value: ISoundboardSoundsResponse) => void;
  api.soundboard.list = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const pending = soundboardStore.load(4);
  const categories = [{ id: 8, guid: "category", serverId: 4, name: "Greetings" }];
  const events = soundboardStore.events({ userId: 1 });
  events[SocketEventType.SOUNDBOARD_UPDATED]({ serverId: 4, sounds: [], categories });
  answer({ success: true, sounds: [], categories: [{ ...categories[0], name: "Old name" }] });
  await pending;
  assert.deepEqual(soundboardStore.get(4)?.categories, categories);
  events[SocketEventType.SOUNDBOARD_UPDATED]({ serverId: 4, sounds: [], categories, uncategorizedPosition: 0 });
  assert.equal(soundboardStore.get(4)?.uncategorizedPosition, 0);
  events[SocketEventType.SOUNDBOARD_UPDATED]({ serverId: 4, sounds: [], categories: [] });
  assert.deepEqual(soundboardStore.get(4)?.categories, []);
  assert.equal(soundboardStore.get(4)?.uncategorizedPosition, undefined, "omitted means last");
  api.soundboard.list = async () => ({ success: true, sounds: [] });
  await soundboardStore.reload(4);
  assert.deepEqual(soundboardStore.get(4)?.categories, [], "older hosts do not require categories");
});
