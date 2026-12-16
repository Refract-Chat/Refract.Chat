import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { arrangeServerChannels, flattenChannelLayout } from "../src/channelLayout";

describe("server channel layout", () => {
  const channel = (id: number, categoryId: number | null, position: number) => ({ id, categoryId, position });
  const category = (id: number, position: number) => ({ id, position });
  const shape = (sections: ReturnType<typeof arrangeServerChannels>) =>
    sections.map((section) => [section.category?.id ?? null, section.channels.map((each) => each.id)]);

  it("puts the uncategorised channels first, then each category in order with its channels in theirs", () => {
    const sections = arrangeServerChannels(
      [channel(1, 20, 1), channel(2, null, 1), channel(3, 10, 0), channel(4, 20, 0), channel(5, null, 0)],
      [category(20, 0), category(10, 1)],
    );
    assert.deepEqual(shape(sections), [
      [null, [5, 2]],
      [20, [4, 1]],
      [10, [3]],
    ]);
    assert.deepEqual(
      flattenChannelLayout(sections).map((each) => each.id),
      [5, 2, 4, 1, 3],
    );
  });

  it("breaks ties by id, keeps empty categories, and shows a channel of an unknown category uncategorised", () => {
    const sections = arrangeServerChannels(
      [channel(7, 10, 0), channel(6, 10, 0), channel(8, 99, 0)],
      [category(11, 0), category(10, 0)],
    );
    assert.deepEqual(shape(sections), [
      [null, [8]],
      [10, [6, 7]],
      [11, []],
    ]);
  });

  it("leaves the arrays it was given alone", () => {
    const channels = [channel(2, null, 1), channel(1, null, 0)];
    const categories = [category(2, 1), category(1, 0)];
    arrangeServerChannels(channels, categories);
    assert.deepEqual(
      channels.map((each) => each.id),
      [2, 1],
    );
    assert.deepEqual(
      categories.map((each) => each.id),
      [2, 1],
    );
  });
});
