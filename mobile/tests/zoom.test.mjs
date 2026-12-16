import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampNumber,
  clampTranslation,
  containSize,
  DOUBLE_TAP_ZOOM,
  doubleTapView,
  focalZoom,
  MAX_PINCH_SCALE,
  MAX_ZOOM,
  MIN_PINCH_SCALE,
  panReach,
} from "../src/lib/zoom.ts";

/** the picture's own coordinate under a point, which a zoom about that point must not change */
function pictureCoordinate(view, point) {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

test("a picture fits its container whole, keeping its shape", () => {
  const container = { width: 400, height: 800 };
  assert.deepEqual(containSize({ width: 1600, height: 800 }, container), { width: 400, height: 200 });
  assert.deepEqual(containSize({ width: 100, height: 400 }, container), { width: 200, height: 800 });
  // before the picture's size is known it is taken to fill the container
  assert.deepEqual(containSize({ width: 0, height: 0 }, container), container);
});

test("a pinch may stretch past the zoom limits, which the settled zoom stays within", () => {
  assert.ok(MIN_PINCH_SCALE < 1);
  assert.ok(MAX_PINCH_SCALE > MAX_ZOOM);
  assert.equal(clampNumber(0.2, 1, MAX_ZOOM), 1);
  assert.equal(clampNumber(12, 1, MAX_ZOOM), MAX_ZOOM);
  assert.equal(clampNumber(2, 1, MAX_ZOOM), 2);
});

test("a zoomed picture moves until its edge meets the container's, and a picture that fits stays centred", () => {
  // 400 wide in a 400 container: nothing to move at fitted, 300 spare each side at 4x
  assert.equal(panReach(400, 400, 1), 0);
  assert.equal(panReach(400, 400, 4), 600);
  assert.equal(clampTranslation(90, 400, 400, 1), 0);
  assert.equal(clampTranslation(-90, 400, 400, 1), 0);
  assert.equal(clampTranslation(900, 400, 400, 4), 600);
  assert.equal(clampTranslation(-900, 400, 400, 4), -600);
  assert.equal(clampTranslation(120, 400, 400, 4), 120);
  // along an axis where the zoomed picture still fits, it stays centred: 200 doubled is 400 in 800
  assert.equal(clampTranslation(50, 200, 800, 2), 0);
});

test("a pinch keeps what is under the fingers under them", () => {
  const start = { scale: 2, x: 10, y: -20 };
  const focal = { x: 50, y: 30 };
  const zoomed = focalZoom(start, focal, focal, 4);
  assert.equal(zoomed.scale, 4);
  assert.deepEqual(pictureCoordinate(zoomed, focal), pictureCoordinate(start, focal));
});

test("a pinch follows the fingers as they move together", () => {
  const start = { scale: 2, x: 10, y: -20 };
  const moved = focalZoom(start, { x: 50, y: 30 }, { x: 70, y: 40 }, 2);
  assert.deepEqual(moved, { scale: 2, x: 30, y: -10 });
});

test("a double tap zooms in on the spot, then back out to fitted", () => {
  const container = { width: 400, height: 800 };
  const content = { width: 400, height: 200 };
  const fitted = { scale: 1, x: 0, y: 0 };
  const zoomed = doubleTapView(fitted, { x: 100, y: -50 }, content, container);
  // 2.5x is 1000 wide in 400: free to move across, but 500 tall in 800: centred up and down
  assert.deepEqual(zoomed, { scale: DOUBLE_TAP_ZOOM, x: -150, y: 0 });
  assert.deepEqual(doubleTapView(zoomed, { x: 100, y: -50 }, content, container), fitted);
});

test("a double tap on a small picture does not pull it off the container", () => {
  const container = { width: 400, height: 800 };
  const content = { width: 200, height: 100 };
  // 2.5x is 500 wide in 400: 50 spare each side, which the tap's pull of -150 is held to
  const zoomed = doubleTapView({ scale: 1, x: 0, y: 0 }, { x: 100, y: 0 }, content, container);
  assert.deepEqual(zoomed, { scale: DOUBLE_TAP_ZOOM, x: -50, y: 0 });
});
