import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import {
  clampView,
  FIT_VIEW,
  pinchView,
  toggleZoom,
  wheelFactor,
  zoomAbout,
  type Point,
  type PanZoomView,
  type Size,
} from "../lib/panZoom";

// a press that moves less than this is still a click
const DRAG_THRESHOLD = 4;
// two taps this close in time and place are a double tap
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_DISTANCE = 24;
const KEY_ZOOM_STEP = 1.25;

/** keep receiving this pointer's events when it leaves the stage */
function capture(event: PointerEvent<HTMLDivElement>) {
  if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
}

/**
 * Zoom and pan for a picture shown in a stage: the mouse wheel (or a trackpad
 * pinch) zooms about the pointer, dragging moves a zoomed picture, two fingers
 * pinch, a double click or tap zooms in on the spot and back out, and + / - / 0
 * zoom in, out and back to fitted.
 *
 * Spread `stageProps` and `stageRef` on the element that clips the picture, and
 * put `contentRef` and `contentStyle` on the element that holds it. The
 * content is laid out at its fitted size; this only moves and scales it.
 */
export function usePanZoom() {
  const stageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<PanZoomView>(FIT_VIEW);
  const viewRef = useRef(view);
  viewRef.current = view;
  // fingers (or the mouse) down, by pointer, where they were last seen
  const pointers = useRef(new Map<number, Point>());
  const travel = useRef(0);
  const dragged = useRef(false);
  const lastTap = useRef<{ time: number; point: Point } | null>(null);

  /** the picture's fitted size and the stage's; transforms do not change offset sizes */
  const measure = useCallback((): { content: Size; stage: Size } | null => {
    const stage = stageRef.current;
    const content = contentRef.current;
    if (!stage || !content) return null;
    return {
      content: { width: content.offsetWidth, height: content.offsetHeight },
      stage: { width: stage.clientWidth, height: stage.clientHeight },
    };
  }, []);

  /** a screen position, measured from the stage's centre */
  const stagePoint = useCallback((clientX: number, clientY: number): Point => {
    const bounds = stageRef.current?.getBoundingClientRect();
    if (!bounds) return { x: 0, y: 0 };
    return { x: clientX - bounds.left - bounds.width / 2, y: clientY - bounds.top - bounds.height / 2 };
  }, []);

  /** apply a change to the view, kept inside what the picture allows */
  const update = useCallback(
    (change: (current: PanZoomView) => PanZoomView) => {
      const sizes = measure();
      if (!sizes) return;
      setView((current) => clampView(change(current), sizes.content, sizes.stage));
    },
    [measure],
  );

  const reset = useCallback(() => setView(FIT_VIEW), []);
  const zoomBy = useCallback(
    (factor: number) => update((current) => zoomAbout(current, current.scale * factor, { x: 0, y: 0 })),
    [update],
  );

  // React's wheel listener is passive, which cannot stop the page scrolling behind
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const point = stagePoint(event.clientX, event.clientY);
      const factor = wheelFactor(event);
      update((current) => zoomAbout(current, current.scale * factor, point));
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [stagePoint, update]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // leave the browser's own zoom shortcuts alone
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      if (event.key === "+" || event.key === "=") zoomBy(KEY_ZOOM_STEP);
      else if (event.key === "-" || event.key === "_") zoomBy(1 / KEY_ZOOM_STEP);
      else if (event.key === "0") reset();
      else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [zoomBy, reset]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // the right button is the context menu's
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (pointers.current.size === 0) {
      travel.current = 0;
      dragged.current = false;
    }
    pointers.current.set(event.pointerId, stagePoint(event.clientX, event.clientY));
    // A second finger is a pinch, not a tap or drag.
    if (pointers.current.size > 1) dragged.current = true;
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    const point = stagePoint(event.clientX, event.clientY);
    pointers.current.set(event.pointerId, point);

    if (pointers.current.size > 1) {
      // a pinch follows two fingers; a third is ignored
      const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
      if (!other) return;
      capture(event);
      update((current) => pinchView(current, [previous, other], [point, other]));
      return;
    }

    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    travel.current += Math.hypot(dx, dy);
    if (travel.current < DRAG_THRESHOLD) return;
    dragged.current = true;
    // Capture only once it is a drag, so a plain click still lands on what was clicked.
    if (viewRef.current.scale > 1) {
      capture(event);
      update((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const point = pointers.current.get(event.pointerId);
    pointers.current.delete(event.pointerId);
    if (!point || dragged.current) {
      lastTap.current = null;
      return;
    }
    const previousTap = lastTap.current;
    const now = event.timeStamp;
    if (
      previousTap &&
      now - previousTap.time < DOUBLE_TAP_MS &&
      Math.hypot(point.x - previousTap.point.x, point.y - previousTap.point.y) < DOUBLE_TAP_DISTANCE
    ) {
      lastTap.current = null;
      update((current) => toggleZoom(current, point));
    } else {
      lastTap.current = { time: now, point };
    }
  };

  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    lastTap.current = null;
  };

  const contentStyle: CSSProperties = {
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
    willChange: "transform",
  };

  return {
    stageRef,
    contentRef,
    stageProps: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
    contentStyle,
    /** zoomed in past fitted, so dragging moves the picture */
    zoomed: view.scale > 1,
    /** whether the press that is ending (or just ended) was a drag or pinch, not a click */
    wasDragged: () => dragged.current,
  };
}
