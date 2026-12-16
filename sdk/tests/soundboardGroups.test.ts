import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { groupSoundboardSounds } from "../src/soundboardGroups.js";
import type { ISoundboardCategory, ISoundboardSound } from "../src/types/api.base.js";

const categories = [
  { id: 1, name: "Reactions" },
  { id: 2, name: "Entrances" },
  { id: 3, name: "Empty" },
] as ISoundboardCategory[];
const sounds = [
  { id: 1, name: "Airhorn", categoryId: 1, createdAt: "2026-01-01T00:00:00Z" },
  { id: 2, name: "Applause", categoryId: 1, createdAt: "2026-03-01T00:00:00Z" },
  { id: 3, name: "Welcome", categoryId: 2, createdAt: "2026-01-01T00:00:00Z" },
  { id: 4, name: "Orphan", categoryId: 99, createdAt: "2026-01-01T00:00:00Z" },
  { id: 5, name: "Legacy", createdAt: "2026-01-01T00:00:00Z" },
] as ISoundboardSound[];
const names = (groups: ReturnType<typeof groupSoundboardSounds>) =>
  groups.map((group) => [group.name, group.sounds.map((sound) => sound.name)]);

describe("soundboard grouping and search", () => {
  it("keeps the server's category order and keeps uncategorized and deleted-category sounds accessible", () => {
    assert.deepEqual(names(groupSoundboardSounds(sounds, categories)), [
      ["Reactions", ["Airhorn", "Applause"]],
      ["Entrances", ["Welcome"]],
      ["Uncategorized", ["Legacy", "Orphan"]],
    ]);
    assert.deepEqual(
      sounds.map((sound) => sound.id),
      [1, 2, 3, 4, 5],
    );
  });
  it("matches sound and category names without regard to case and accepts older boards without categories", () => {
    assert.deepEqual(
      groupSoundboardSounds(sounds, categories, { query: " REACTions " })[0].sounds.map((sound) => sound.id),
      [1, 2],
    );
    assert.deepEqual(
      groupSoundboardSounds(sounds, categories, { query: "airH" })[0].sounds.map((sound) => sound.id),
      [1],
    );
    assert.deepEqual(groupSoundboardSounds(sounds, categories, { query: "missing" }), []);
    assert.equal(groupSoundboardSounds(sounds)[0].sounds.length, sounds.length);
  });

  it("places Uncategorized where the server put it", () => {
    assert.deepEqual(
      groupSoundboardSounds(sounds, categories, { uncategorizedPosition: 0 }).map((group) => group.id),
      [null, 1, 2],
    );
    assert.deepEqual(
      groupSoundboardSounds(sounds, categories, { uncategorizedPosition: 1 }).map((group) => group.id),
      [1, null, 2],
    );
  });
  it("sorts newest first on request and keeps empty groups when asked", () => {
    assert.deepEqual(
      groupSoundboardSounds(sounds, categories, { sort: "newest" })[0].sounds.map((s) => s.name),
      ["Applause", "Airhorn"],
    );
    assert.deepEqual(
      groupSoundboardSounds([], categories, { keepEmpty: true }).map((group) => group.id),
      [1, 2, 3, null],
    );
  });
});
