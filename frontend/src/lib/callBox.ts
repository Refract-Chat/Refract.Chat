/**
 * Where the call panel sits: plain helpers for FloatingCallBar, kept free of
 * React so they can be tested on their own.
 *
 * The panel is docked in its slot at the bottom left, above the navigation
 * dock, until its title is dragged somewhere else; dropped back near the slot
 * it docks again.
 */

export interface CallBoxPlacement {
  docked: boolean;
  /** its top left corner while it floats */
  position: { left: number; top: number } | null;
  /** neither dragged nor moved by the keyboard until unlocked */
  locked: boolean;
}

type Box = { left: number; top: number; width: number; height: number };

export const CALL_BOX_STORAGE_KEY = "refract:call-box";
export const DEFAULT_CALL_BOX: CallBoxPlacement = { docked: true, position: null, locked: false };
/** how far from the window's edges a floating panel stays */
export const CALL_BOX_MARGIN = 8;
/** how near its slot the panel has to be dropped to dock there again */
export const CALL_BOX_DOCK_DISTANCE = 64;

/** A placement saved earlier; anything unreadable is the default, docked one. */
export function parseCallBoxPlacement(stored: string | null): CallBoxPlacement {
  try {
    const value = JSON.parse(stored ?? "null") as Partial<CallBoxPlacement> | null;
    if (!value || typeof value !== "object") return DEFAULT_CALL_BOX;
    const position =
      value.position && Number.isFinite(value.position.left) && Number.isFinite(value.position.top)
        ? { left: value.position.left, top: value.position.top }
        : null;
    return {
      docked: value.docked !== false || !position,
      position,
      locked: value.locked === true,
    };
  } catch {
    return DEFAULT_CALL_BOX;
  }
}

/** The nearest top left corner to `position` that keeps the whole panel in the window. */
export function fitCallBox(
  position: { left: number; top: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const most = (room: number, extent: number) => Math.max(CALL_BOX_MARGIN, room - extent - CALL_BOX_MARGIN);
  return {
    left: Math.round(Math.min(Math.max(position.left, CALL_BOX_MARGIN), most(viewport.width, size.width))),
    top: Math.round(Math.min(Math.max(position.top, CALL_BOX_MARGIN), most(viewport.height, size.height))),
  };
}

/** Whether a panel being dragged is close enough to its slot to dock there: its left and bottom edges near the slot's. */
export function isNearCallBoxSlot(panel: Box, slot: Box): boolean {
  return (
    Math.abs(panel.left - slot.left) <= CALL_BOX_DOCK_DISTANCE &&
    Math.abs(panel.top + panel.height - (slot.top + slot.height)) <= CALL_BOX_DOCK_DISTANCE
  );
}
