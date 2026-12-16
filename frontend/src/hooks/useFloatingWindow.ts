import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from "react";

import { callDrop, type CallDrag } from "../lib/callDrop";
import {
  callBarAnchor,
  clampFloatingOffset,
  clampFloatingWidth,
  dockedPlayerBox,
  isNearDock,
  parseFloatingOffset,
  type FloatingOffset,
  type Rect,
} from "../lib/floatingPlayer";

/** how far a press moves before it drags the window rather than clicks it */
const DRAG_THRESHOLD = 4;
/** how far an arrow key moves the window, and with shift held */
const NUDGE = 16;
const NUDGE_FAR = 64;

function readStoredOffset(key: string, fallback?: () => FloatingOffset): FloatingOffset {
  try {
    const stored = window.localStorage.getItem(key);
    if (!stored && fallback) return fallback();
    return parseFloatingOffset(stored);
  } catch {
    return parseFloatingOffset(null);
  }
}

function storeOffset(key: string, offset: FloatingOffset) {
  try {
    window.localStorage.setItem(key, JSON.stringify(offset));
  } catch {
    // somewhere to put it next time is a nicety
  }
}

function readStoredDocked(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function storeDocked(key: string, docked: boolean) {
  try {
    window.localStorage.setItem(key, String(docked));
  } catch {
    // as above
  }
}

const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

export interface FloatingWindowOptions {
  /** where its position, and whether it was left docked, are remembered */
  positionKey: string;
  dockedKey: string;
  /** where it starts before it has ever been moved; the bottom right corner otherwise */
  startOffset?: () => FloatingOffset;
  /** what it docks onto: the call bar, or a window docked there already; null floats it */
  anchor: Rect | null;
  /** whether it can be made bigger and smaller */
  resizable: boolean;
  /** back to what it shows: Enter, a double-click, or a click with activateOnClick */
  onActivate: () => void;
  activateOnClick?: boolean;
  /** what dropping it on a conversation opens beside it; without one it only moves */
  callDrag?: CallDrag;
  /**
   * false while its element is something else for a while, such as the
   * activity's page laid over the stage: its size then says nothing about
   * where the window fits
   */
  active?: boolean;
}

/**
 * A small 16:9 window over the app, such as the stream and activity mini
 * windows: dragged anywhere, docked on the call bar, resized, and moved with
 * the keyboard. Dropped on a conversation's target, it opens its call beside
 * that conversation and goes back where it was picked up.
 *
 * Positions are measured from the window's right and bottom edges, so it
 * keeps its corner as the window is resized.
 */
export function useFloatingWindow({
  positionKey,
  dockedKey,
  startOffset,
  anchor,
  resizable,
  onActivate,
  activateOnClick = false,
  callDrag,
  active = true,
}: FloatingWindowOptions) {
  const ref = useRef<HTMLDivElement>(null);
  const saveOffset = (offset: FloatingOffset) => storeOffset(positionKey, offset);
  const saveDocked = (docked: boolean) => storeDocked(dockedKey, docked);
  const [offset, setOffset] = useState(() => readStoredOffset(positionKey, startOffset));
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    from: FloatingOffset;
    docked: boolean;
    width: number;
    moved: boolean;
    callDrag?: CallDrag;
  } | null>(null);
  const resize = useRef<{ pointerId: number; x: number; width: number; left: number; top: number } | null>(null);
  const [width, setWidth] = useState(352);

  // docked, it sits on top of its anchor and follows it; without one (the
  // classic layout) it floats wherever it was left
  const [docked, setDocked] = useState(() => !!callBarAnchor.get().rect || readStoredDocked(dockedKey));
  const dockBox = docked && anchor ? dockedPlayerBox(anchor, viewport()) : null;
  const undock = () => {
    if (!docked) return;
    if (ref.current) setWidth(clampFloatingWidth(ref.current.offsetWidth, viewport()));
    setDocked(false);
    saveDocked(false);
  };
  const dock = () => {
    setDocked(true);
    saveDocked(true);
  };

  /** where the window is now, measured from the right and bottom edges, docked or not */
  const currentOffset = (): FloatingOffset => {
    const element = ref.current;
    if (!element) return offset;
    const rect = element.getBoundingClientRect();
    return { right: window.innerWidth - rect.right, bottom: window.innerHeight - rect.bottom };
  };

  /** the box a window at this offset takes up, for testing it against the anchor */
  const boxAt = (at: FloatingOffset) => {
    const width = ref.current?.offsetWidth ?? 0;
    const height = ref.current?.offsetHeight ?? 0;
    return {
      left: window.innerWidth - at.right - width,
      top: window.innerHeight - at.bottom - height,
      width,
      height,
    };
  };

  /** the nearest position to this one with the whole window in view */
  const fit = useCallback((wanted: FloatingOffset): FloatingOffset => {
    const element = ref.current;
    if (!element) return wanted;
    return clampFloatingOffset(wanted, { width: element.offsetWidth, height: element.offsetHeight }, viewport());
  }, []);

  // a position saved in a bigger window, or a window made smaller since,
  // would leave it partly out of sight
  useLayoutEffect(() => {
    if (!active) return;
    const refit = () => {
      setWidth((current) => clampFloatingWidth(current, viewport()));
      setOffset((current) => {
        const next = fit(current);
        return next.right === current.right && next.bottom === current.bottom ? current : next;
      });
    };
    refit();
    window.addEventListener("resize", refit);
    return () => window.removeEventListener("resize", refit);
  }, [fit, active]);
  useLayoutEffect(() => {
    if (active) setOffset((current) => fit(current));
  }, [width, fit, active]);
  useEffect(
    () => () => {
      callBarAnchor.setHover(false);
      // going mid-drag, such as when its stream ends, takes the drop targets with it
      if (drag.current?.callDrag) callDrop.cancel();
    },
    [],
  );

  const resizeTo = (wanted: number, left: number, top: number) => {
    const size = viewport();
    const nextWidth = clampFloatingWidth(wanted, size);
    const next = clampFloatingOffset(
      { right: size.width - left - nextWidth, bottom: size.height - top - (nextWidth * 9) / 16 },
      { width: nextWidth, height: (nextWidth * 9) / 16 },
      size,
    );
    setWidth(nextWidth);
    setOffset(next);
    saveOffset(next);
  };

  const moveTo = (wanted: FloatingOffset) => {
    const next = fit(wanted);
    setOffset(next);
    return next;
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // the controls keep their clicks
    if (event.button !== 0 || (event.target as Element).closest("button")) return;
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: currentOffset(),
      docked,
      width,
      moved: false,
      callDrag,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  /** where the drag has taken the window; null until it has gone far enough to be one */
  const dragged = (event: PointerEvent<HTMLDivElement>): FloatingOffset | null => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return null;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return null;
    current.moved = true;
    return { right: current.from.right - dx, bottom: current.from.bottom - dy };
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const wanted = dragged(event);
    if (!wanted) return;
    // picking it up off the bar floats it again
    undock();
    const next = moveTo(wanted);
    if (anchor) callBarAnchor.setHover(isNearDock(boxAt(next), anchor));
    const carried = drag.current?.callDrag;
    if (carried) callDrop.move(carried, event.clientX, event.clientY);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const current = drag.current;
    const wanted = dragged(event);
    if (wanted && !cancelled && current?.callDrag && callDrop.drop(event.clientX, event.clientY)) {
      // opened beside a conversation: the window goes back to where it was picked up
      setWidth(current.width);
      setOffset(current.from);
      setDocked(current.docked);
      saveDocked(current.docked);
    } else if (wanted) {
      if (current?.callDrag) callDrop.cancel();
      const next = moveTo(wanted);
      if (anchor && isNearDock(boxAt(next), anchor)) dock();
      else saveOffset(next);
    } else if (
      activateOnClick &&
      !cancelled &&
      current?.pointerId === event.pointerId &&
      !current.moved &&
      !(event.target as Element).closest("button")
    ) {
      onActivate();
    }
    callBarAnchor.setHover(false);
    drag.current = null;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // arrow keys on a control are the control's
    if (event.target !== event.currentTarget) return;
    const step = event.shiftKey ? NUDGE_FAR : NUDGE;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      const from = currentOffset();
      undock();
      saveOffset(moveTo({ right: from.right + move[0], bottom: from.bottom + move[1] }));
    } else if (event.key === "Enter") {
      event.preventDefault();
      onActivate();
    } else if (resizable && (event.key === "+" || event.key === "=" || event.key === "-")) {
      event.preventDefault();
      const rect = ref.current?.getBoundingClientRect();
      if (rect) {
        undock();
        resizeTo(rect.width + (event.key === "-" ? -32 : 32), rect.left, rect.top);
      }
    } else if (anchor && event.key === "Home") {
      event.preventDefault();
      dock();
    }
  };

  const handleDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    // a click already went back
    if (!activateOnClick && !(event.target as Element).closest("button")) onActivate();
  };

  const style: CSSProperties = dockBox
    ? { left: dockBox.left, bottom: dockBox.bottom, width: dockBox.width }
    : { right: offset.right, bottom: offset.bottom, ...(resizable ? { width } : {}) };

  return {
    ref,
    /** on its anchor, where it is now */
    dockBox,
    dock,
    style,
    /** for the window itself */
    windowProps: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => finishDrag(event, false),
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => finishDrag(event, true),
      onKeyDown: handleKeyDown,
      onDoubleClick: handleDoubleClick,
    },
    /** for the corner handle that resizes it */
    resizeHandleProps: {
      onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        const rect = ref.current!.getBoundingClientRect();
        resize.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          width: rect.width,
          left: rect.left,
          top: rect.top,
        };
        setOffset(currentOffset());
        undock();
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        const start = resize.current;
        if (start?.pointerId === event.pointerId)
          resizeTo(start.width + event.clientX - start.x, start.left, start.top);
      },
      onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        resize.current = null;
      },
      onPointerCancel: () => {
        resize.current = null;
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = ref.current!.getBoundingClientRect();
        undock();
        resizeTo(rect.width + (["ArrowRight", "ArrowDown"].includes(event.key) ? 32 : -32), rect.left, rect.top);
      },
    },
  };
}
