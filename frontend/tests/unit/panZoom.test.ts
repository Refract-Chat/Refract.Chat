import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clampView,
  DOUBLE_TAP_ZOOM,
  FIT_VIEW,
  MAX_ZOOM,
  pinchView,
  toggleZoom,
  wheelFactor,
  zoomAbout,
} from "../../src/lib/panZoom.ts";

const content = { width: 400, height: 300 };
const stage = { width: 800, height: 600 };

/** the picture's own coordinate under a stage point, which a zoom about that point must not change */
function pictureCoordinate(view: { scale: number; x: number; y: number }, point: { x: number; y: number }) {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

describe("zooming a picture", () => {
  it("keeps what is under the pointer where it is", () => {
    const point = { x: 120, y: -40 };
    const start = { scale: 1.5, x: 30, y: -10 };
    const zoomed = zoomAbout(start, 3, point);
    assert.equal(zoomed.scale, 3);
    const before = pictureCoordinate(start, point);
    const after = pictureCoordinate(zoomed, point);
    assert.ok(Math.abs(before.x - after.x) < 1e-9);
    assert.ok(Math.abs(before.y - after.y) < 1e-9);
  });

  it("zooms about the centre without moving", () => {
    assert.deepEqual(zoomAbout(FIT_VIEW, 2, { x: 0, y: 0 }), { scale: 2, x: 0, y: 0 });
  });

  it("stops at fitted and at the largest zoom", () => {
    assert.equal(zoomAbout(FIT_VIEW, 0.2, { x: 10, y: 10 }).scale, 1);
    assert.equal(zoomAbout({ scale: 4, x: 0, y: 0 }, 1000, { x: 10, y: 10 }).scale, MAX_ZOOM);
  });

  it("anchors on the pointer when the zoom is held at the limit", () => {
    const point = { x: 50, y: 25 };
    const start = { scale: 6, x: 20, y: 10 };
    const zoomed = zoomAbout(start, 1000, point);
    const before = pictureCoordinate(start, point);
    const after = pictureCoordinate(zoomed, point);
    assert.ok(Math.abs(before.x - after.x) < 1e-9);
    assert.ok(Math.abs(before.y - after.y) < 1e-9);
  });
});

describe("keeping the picture in its stage", () => {
  it("leaves a picture that fits centred, however it was moved", () => {
    assert.deepEqual(clampView({ scale: 1, x: 90, y: -90 }, content, stage), FIT_VIEW);
    // at 1.5x the picture is 600x450, still inside the 800x600 stage
    assert.deepEqual(clampView({ scale: 1.5, x: 90, y: -90 }, content, stage), { scale: 1.5, x: 0, y: 0 });
  });

  it("lets a picture larger than the stage move until its edge meets the stage's", () => {
    // at 4x the picture is 1600x1200: 400 spare on each side across, 300 down
    assert.deepEqual(clampView({ scale: 4, x: 900, y: -900 }, content, stage), { scale: 4, x: 400, y: -300 });
    assert.deepEqual(clampView({ scale: 4, x: 120, y: 60 }, content, stage), { scale: 4, x: 120, y: 60 });
  });

  it("treats each axis on its own", () => {
    // at 3x this is 1200x300: wider than the 800x600 stage but shorter, so it only moves across
    const wide = { width: 400, height: 100 };
    assert.deepEqual(clampView({ scale: 3, x: 500, y: 500 }, wide, stage), { scale: 3, x: 200, y: 0 });
  });

  it("clamps the zoom itself", () => {
    assert.equal(clampView({ scale: 0.4, x: 0, y: 0 }, content, stage).scale, 1);
    assert.equal(clampView({ scale: 50, x: 0, y: 0 }, content, stage).scale, MAX_ZOOM);
  });

  it("has nothing to move before the picture has a size", () => {
    assert.deepEqual(clampView({ scale: 3, x: 40, y: 40 }, { width: 0, height: 0 }, stage), {
      scale: 3,
      x: 0,
      y: 0,
    });
  });
});

describe("the wheel", () => {
  it("zooms in turning away and out turning toward", () => {
    assert.ok(wheelFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false }) > 1);
    assert.ok(wheelFactor({ deltaY: 100, deltaMode: 0, ctrlKey: false }) < 1);
    assert.equal(wheelFactor({ deltaY: 0, deltaMode: 0, ctrlKey: false }), 1);
  });

  it("answers a trackpad pinch (ctrl + wheel) more strongly than a wheel for the same distance", () => {
    const wheel = wheelFactor({ deltaY: -4, deltaMode: 0, ctrlKey: false });
    const pinch = wheelFactor({ deltaY: -4, deltaMode: 0, ctrlKey: true });
    assert.ok(pinch > wheel);
  });

  it("reads wheels that report lines as the pixels they stand for", () => {
    assert.equal(
      wheelFactor({ deltaY: -3, deltaMode: 1, ctrlKey: false }),
      wheelFactor({ deltaY: -48, deltaMode: 0, ctrlKey: false }),
    );
  });
});

describe("pinching", () => {
  it("zooms by how far apart the fingers went, about where they started", () => {
    const from = [
      { x: -50, y: 0 },
      { x: 50, y: 0 },
    ] as const;
    const to = [
      { x: -100, y: 0 },
      { x: 100, y: 0 },
    ] as const;
    assert.deepEqual(pinchView(FIT_VIEW, from, to), { scale: 2, x: 0, y: 0 });
  });

  it("follows the fingers as they move together", () => {
    const from = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ] as const;
    const to = [
      { x: 30, y: 20 },
      { x: 130, y: 20 },
    ] as const;
    assert.deepEqual(pinchView({ scale: 2, x: 0, y: 0 }, from, to), { scale: 2, x: 30, y: 20 });
  });

  it("ignores two fingers on the same spot", () => {
    const together = [
      { x: 5, y: 5 },
      { x: 5, y: 5 },
    ] as const;
    assert.deepEqual(pinchView(FIT_VIEW, together, together), FIT_VIEW);
  });
});

describe("double click", () => {
  it("zooms in on the spot, then back out to fitted", () => {
    const point = { x: 80, y: -20 };
    const zoomed = toggleZoom(FIT_VIEW, point);
    assert.equal(zoomed.scale, DOUBLE_TAP_ZOOM);
    assert.deepEqual(pictureCoordinate(zoomed, point), pictureCoordinate(FIT_VIEW, point));
    assert.deepEqual(toggleZoom(zoomed, point), FIT_VIEW);
  });
});
