export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/**
 * How a picture sits in its stage: `scale` is relative to the fitted size (1 is
 * the whole picture in view), and x / y move its centre away from the centre of
 * the stage, in screen pixels. Points handed to the helpers below are measured
 * from the stage's centre too.
 */
export interface PanZoomView {
  scale: number;
  x: number;
  y: number;
}

export const FIT_VIEW: PanZoomView = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 8;
/** how far a double click or double tap goes in */
export const DOUBLE_TAP_ZOOM = 2.5;

// A mouse wheel notch reports about 100px. A trackpad pinch arrives as ctrl +
// wheel in far smaller steps, so it needs a stronger response to feel the same.
const WHEEL_SENSITIVITY = 0.0015;
const PINCH_WHEEL_SENSITIVITY = 0.01;
const LINE_HEIGHT_PX = 16;
const PAGE_HEIGHT_PX = 400;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

/** how far a picture may move off centre along one axis: until its edge meets the stage's */
function reach(contentSize: number, stageSize: number, scale: number) {
  return Math.max(0, (contentSize * scale - stageSize) / 2);
}

/** keep the picture at a zoom it allows, and as much of it in the stage as fits */
export function clampView(view: PanZoomView, content: Size, stage: Size, maxScale = MAX_ZOOM): PanZoomView {
  const scale = clamp(view.scale, 1, maxScale);
  const reachX = reach(content.width, stage.width, scale);
  const reachY = reach(content.height, stage.height, scale);
  // a picture smaller than the stage (on an axis) stays centred on it
  return {
    scale,
    x: reachX > 0 ? clamp(view.x, -reachX, reachX) : 0,
    y: reachY > 0 ? clamp(view.y, -reachY, reachY) : 0,
  };
}

/** zoom to `scale`, keeping whatever is under `point` where it is */
export function zoomAbout(view: PanZoomView, scale: number, point: Point, maxScale = MAX_ZOOM): PanZoomView {
  const next = clamp(scale, 1, maxScale);
  const ratio = next / view.scale;
  return { scale: next, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio };
}

/** two fingers moved from `from` to `to`: zoom by how far apart they went, and follow where they went */
export function pinchView(
  view: PanZoomView,
  from: readonly [Point, Point],
  to: readonly [Point, Point],
  maxScale = MAX_ZOOM,
): PanZoomView {
  const before = Math.hypot(from[0].x - from[1].x, from[0].y - from[1].y);
  const after = Math.hypot(to[0].x - to[1].x, to[0].y - to[1].y);
  if (before === 0) return view;
  const start = { x: (from[0].x + from[1].x) / 2, y: (from[0].y + from[1].y) / 2 };
  const end = { x: (to[0].x + to[1].x) / 2, y: (to[0].y + to[1].y) / 2 };
  const zoomed = zoomAbout(view, (view.scale * after) / before, start, maxScale);
  return { ...zoomed, x: zoomed.x + end.x - start.x, y: zoomed.y + end.y - start.y };
}

/** what a wheel turn multiplies the zoom by; turning away from you zooms in */
export function wheelFactor(event: { deltaY: number; deltaMode: number; ctrlKey: boolean }): number {
  const unit = event.deltaMode === 1 ? LINE_HEIGHT_PX : event.deltaMode === 2 ? PAGE_HEIGHT_PX : 1;
  return Math.exp(-event.deltaY * unit * (event.ctrlKey ? PINCH_WHEEL_SENSITIVITY : WHEEL_SENSITIVITY));
}

/** a double click or tap: back out when zoomed in, otherwise in on the spot */
export function toggleZoom(view: PanZoomView, point: Point): PanZoomView {
  return view.scale > 1 ? FIT_VIEW : zoomAbout(view, DOUBLE_TAP_ZOOM, point);
}
