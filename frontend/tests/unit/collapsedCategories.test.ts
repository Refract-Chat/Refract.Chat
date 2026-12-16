import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readCollapsedCategories, writeCollapsedCategories } from "../../src/lib/collapsedCategories.ts";

function memoryStore() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

describe("collapsed sidebar categories", () => {
  const account = { userId: 7, instance: "" };

  it("keeps each server's collapsed categories apart, per account", () => {
    const store = memoryStore();
    writeCollapsedCategories(account, 1, [10, 11], store);
    writeCollapsedCategories(account, 2, [20], store);
    assert.deepEqual(readCollapsedCategories(account, 1, store), [10, 11]);
    assert.deepEqual(readCollapsedCategories(account, 2, store), [20]);
    assert.deepEqual(readCollapsedCategories({ userId: 8, instance: "" }, 1, store), []);

    writeCollapsedCategories(account, 1, [], store);
    assert.deepEqual(readCollapsedCategories(account, 1, store), []);
    writeCollapsedCategories(account, 2, [], store);
    assert.equal(store.items.size, 0);
  });

  it("reads nothing from missing, malformed or failing storage", () => {
    const store = memoryStore();
    store.setItem("refract:collapsed-categories::7", "{not json");
    assert.deepEqual(readCollapsedCategories(account, 1, store), []);
    store.setItem("refract:collapsed-categories::7", JSON.stringify({ 1: [10, "x", -1, 1.5] }));
    assert.deepEqual(readCollapsedCategories(account, 1, store), [10]);
    assert.deepEqual(readCollapsedCategories(account, 1, null), []);

    const failing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {},
    };
    assert.deepEqual(readCollapsedCategories(account, 1, failing), []);
    assert.doesNotThrow(() => writeCollapsedCategories(account, 1, [10], failing));
  });
});
