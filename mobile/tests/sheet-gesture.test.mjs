import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldDismissSheet } from "../src/lib/sheetGesture.ts";

test("small pulls and upward releases leave a menu open", () => {
  assert.equal(shouldDismissSheet(30, 0.1, 400), false);
  assert.equal(shouldDismissSheet(-150, -1, 400), false);
  assert.equal(shouldDismissSheet(30, -1, 400), false);
  assert.equal(shouldDismissSheet(2, 2, 400), false);
});

test("an intentional downward flick dismisses without a long drag", () => {
  assert.equal(shouldDismissSheet(24, 0.9, 600), true);
  assert.equal(shouldDismissSheet(24, 0.2, 600), false);
});

test("a deliberate slow pull dismisses sheets of different heights", () => {
  assert.equal(shouldDismissSheet(70, 0.1, 160), true);
  assert.equal(shouldDismissSheet(110, 0.1, 400), true);
  assert.equal(shouldDismissSheet(130, 0.1, 900), true);
  assert.equal(shouldDismissSheet(50, 0.1, 160), false);
});
