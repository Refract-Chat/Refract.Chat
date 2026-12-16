import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";

const positionKey = "refract-beam-position";
type Position = { x: number; y: number };
type Bounds = { width: number; height: number };
const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));

function readPosition(): Position | null {
  try {
    const value = JSON.parse(localStorage.getItem(positionKey) ?? "null");
    if (value && Number.isFinite(value.x) && Number.isFinite(value.y)) {
      return { x: clamp(value.x, 1), y: clamp(value.y, 1) };
    }
  } catch {
    /* Storage may be unavailable. */
  }
  return null;
}

function savePosition(position: Position | null) {
  try {
    if (position) localStorage.setItem(positionKey, JSON.stringify(position));
    else localStorage.removeItem(positionKey);
  } catch {
    /* Moving Beam still works without storage. */
  }
}

function measure(dock: HTMLElement): Bounds {
  const parent = dock.offsetParent;
  return {
    width: Math.max(0, (parent?.clientWidth ?? window.innerWidth) - dock.offsetWidth),
    height: Math.max(0, (parent?.clientHeight ?? window.innerHeight) - dock.offsetHeight),
  };
}

/** Keep a floating Beam inside his host, including after resize or compacting. */
export function useBeamDrag(dock: RefObject<HTMLDivElement | null>, enabled: boolean, host: Element | null) {
  const [position, setPosition] = useState(readPosition);
  const currentPosition = useRef(position);
  const [bounds, setBounds] = useState<Bounds>({ width: 0, height: 0 });
  const [dragging, setDragging] = useState(false);
  const suppressClick = useRef(false);
  const gesture = useRef<{
    id: number;
    target: HTMLElement;
    pointer: Position;
    origin: Position;
    previous: Position | null;
    moved: boolean;
  } | null>(null);

  const moveTo = (next: Position | null) => {
    currentPosition.current = next;
    setPosition(next);
  };

  useLayoutEffect(() => {
    const element = dock.current;
    if (!enabled || !element) return;
    let previous: { compact: string | undefined; bounds: Bounds; center: Position } | undefined;
    const updateBounds = () => {
      const next = measure(element);
      const sprite = element.querySelector(".beam-body")?.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const center = sprite
        ? { x: sprite.left + sprite.width / 2 - box.left, y: sprite.top + sprite.height / 2 - box.top }
        : { x: box.width / 2, y: box.height / 2 };
      const compact = element.dataset.compact;
      const pos = currentPosition.current;
      if (pos && previous && previous.compact !== compact && !gesture.current) {
        // Keep Beam's on-screen center when the card moves beside him. Preserve snapped edges.
        const anchor = (fraction: number, before: number, after: number, shift: number) =>
          fraction === 0 || fraction === 1 || !after ? fraction : clamp(fraction * before + shift, after) / after;
        const pinned = {
          x: anchor(pos.x, previous.bounds.width, next.width, previous.center.x - center.x),
          y: anchor(pos.y, previous.bounds.height, next.height, previous.center.y - center.y),
        };
        moveTo(pinned);
        savePosition(pinned);
      }
      previous = { compact, bounds: next, center };
      setBounds((previous) => (previous.width === next.width && previous.height === next.height ? previous : next));
    };
    const observer = new ResizeObserver(updateBounds);
    observer.observe(element);
    if (element.offsetParent) observer.observe(element.offsetParent);
    window.addEventListener("resize", updateBounds);
    updateBounds();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateBounds);
      const active = gesture.current;
      gesture.current = null;
      if (active?.target.hasPointerCapture(active.id)) active.target.releasePointerCapture(active.id);
      setDragging(false);
    };
  }, [dock, enabled, host]);

  const onPointerDownCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (!enabled || !event.isPrimary || event.button !== 0 || gesture.current || !dock.current) return;
    const target = (event.target as Element).closest<HTMLElement>(".beam-character");
    if (!target) return;
    const available = measure(dock.current);
    setBounds(available);
    suppressClick.current = false;
    gesture.current = {
      id: event.pointerId,
      target,
      pointer: { x: event.clientX, y: event.clientY },
      origin: { x: dock.current.offsetLeft, y: dock.current.offsetTop },
      previous: currentPosition.current,
      moved: false,
    };
    target.setPointerCapture(event.pointerId);
  };

  const onPointerMoveCapture = (event: PointerEvent<HTMLDivElement>) => {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId || !dock.current) return;
    const dx = event.clientX - active.pointer.x;
    const dy = event.clientY - active.pointer.y;
    if (!active.moved && Math.hypot(dx, dy) < 5) return;
    active.moved = true;
    suppressClick.current = true;
    setDragging(true);
    event.preventDefault();
    const available = measure(dock.current);
    moveTo({
      x: available.width ? clamp(active.origin.x + dx, available.width) / available.width : 0,
      y: available.height ? clamp(active.origin.y + dy, available.height) / available.height : 0,
    });
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    gesture.current = null;
    setDragging(false);
    if (cancelled) {
      suppressClick.current = false;
      moveTo(active.previous);
    } else if (active.moved) savePosition(currentPosition.current);
    if (active.target.hasPointerCapture(active.id)) active.target.releasePointerCapture(active.id);
  };

  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    if (!(event.target as Element).closest(".beam-character") || event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!enabled || !(event.target as Element).closest(".beam-character") || !dock.current) return;
    const step = event.shiftKey ? 40 : 16;
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const direction = directions[event.key];
    if (!direction && event.key !== "Home") return;
    event.preventDefault();
    event.stopPropagation();
    suppressClick.current = false;
    const available = measure(dock.current);
    const next = direction
      ? {
          x: available.width ? clamp(dock.current.offsetLeft + direction[0], available.width) / available.width : 0,
          y: available.height ? clamp(dock.current.offsetTop + direction[1], available.height) / available.height : 0,
        }
      : null;
    moveTo(next);
    savePosition(next);
  };

  return {
    dragging,
    style:
      enabled && position
        ? ({ right: (1 - position.x) * bounds.width, bottom: (1 - position.y) * bounds.height } as CSSProperties)
        : undefined,
    handlers: {
      onPointerDownCapture,
      onPointerMoveCapture,
      onPointerUpCapture: (event: PointerEvent<HTMLDivElement>) => finishDrag(event),
      onPointerCancelCapture: (event: PointerEvent<HTMLDivElement>) => finishDrag(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => finishDrag(event),
      onClickCapture,
      onKeyDownCapture,
    },
  };
}
