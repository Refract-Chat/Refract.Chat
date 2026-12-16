// Maths for zooming a picture on screen. These run on the UI thread inside
// gesture callbacks (the "worklet" directive), so they are plain functions of
// plain values: no closures over state, nothing from React.

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/**
 * How a picture sits in the view that shows it: `scale` is relative to the
 * fitted size (1 is the whole picture in view), and x / y move its centre away
 * from the centre of that view, in points. Points handed to the helpers below
 * are measured from the view's centre too.
 */
export interface ZoomView {
  scale: number;
  x: number;
  y: number;
}

export const MAX_ZOOM = 5;
/** how far a double tap goes in */
export const DOUBLE_TAP_ZOOM = 2.5;
// a pinch may stretch past the limits and springs back when let go
export const MIN_PINCH_SCALE = 0.6;
export const MAX_PINCH_SCALE = MAX_ZOOM * 1.25;

export function clampNumber(value: number, min: number, max: number) {
  "worklet";
  return Math.min(Math.max(value, min), max);
}

/** the size a picture is drawn at when fitted whole into its container (resizeMode "contain") */
export function containSize(natural: Size, container: Size): Size {
  "worklet";
  if (!natural.width || !natural.height) return container;
  const ratio = Math.min(container.width / natural.width, container.height / natural.height);
  return { width: natural.width * ratio, height: natural.height * ratio };
}

/** how far a picture may move off centre along one axis: until its edge meets the container's */
export function panReach(contentSize: number, containerSize: number, scale: number) {
  "worklet";
  return Math.max(0, (contentSize * scale - containerSize) / 2);
}

/** keep a movement along one axis within what the picture allows; a picture that fits stays centred */
export function clampTranslation(translation: number, contentSize: number, containerSize: number, scale: number) {
  "worklet";
  const reach = panReach(contentSize, containerSize, scale);
  return reach > 0 ? clampNumber(translation, -reach, reach) : 0;
}

/**
 * Where a picture goes while fingers pinch: it was `start` when they first
 * touched, with `startFocal` between them, and now `focal` is between them
 * and the pinch has scaled it to `scale`. What was under the fingers stays
 * under them, so it zooms about them and follows them as they move.
 */
export function focalZoom(start: ZoomView, startFocal: Point, focal: Point, scale: number): ZoomView {
  "worklet";
  const ratio = scale / start.scale;
  return {
    scale,
    x: focal.x - (startFocal.x - start.x) * ratio,
    y: focal.y - (startFocal.y - start.y) * ratio,
  };
}

/** a double tap at `point`: back out to fitted when zoomed in, otherwise in on the spot */
export function doubleTapView(current: ZoomView, point: Point, content: Size, container: Size): ZoomView {
  "worklet";
  if (current.scale > 1) return { scale: 1, x: 0, y: 0 };
  const zoomed = focalZoom(current, point, point, DOUBLE_TAP_ZOOM);
  return {
    scale: zoomed.scale,
    x: clampTranslation(zoomed.x, content.width, container.width, zoomed.scale),
    y: clampTranslation(zoomed.y, content.height, container.height, zoomed.scale),
  };
}
