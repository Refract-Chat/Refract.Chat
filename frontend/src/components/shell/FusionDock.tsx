import { GripVertical, LockKeyholeOpen } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../ui/context-menu";
import "./dock.css";

type Position = { left: number; top: number };
type HeaderSide = "left" | "right";
type SnapTarget = HeaderSide | "bottom" | null;
type Placement = {
  pinned: boolean;
  position: Position | null;
  relative: Position | null;
  edge: "top" | "bottom" | null;
  side: HeaderSide;
  bottomSide: HeaderSide | null;
  topOffset: number;
};
const STORAGE_KEY = "refract:fusion-dock";
const MARGIN = 8;
// Narrower than this, the command bar's label is mostly cut off.
const READABLE_COMMAND = 240;

function readPlacement(): Placement {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Placement> | null;
    if (stored && typeof stored.pinned === "boolean") {
      const position = stored.position;
      const relative = stored.relative;
      return {
        pinned: stored.pinned,
        position: position && Number.isFinite(position.left) && Number.isFinite(position.top) ? position : null,
        relative:
          relative && Number.isFinite(relative.left) && Number.isFinite(relative.top)
            ? { left: Math.max(0, Math.min(1, relative.left)), top: Math.max(0, Math.min(1, relative.top)) }
            : null,
        edge: stored.edge === "top" ? "top" : stored.edge === "bottom" || !position ? "bottom" : null,
        side: stored.side === "right" ? "right" : "left",
        bottomSide: stored.bottomSide === "left" || stored.bottomSide === "right" ? stored.bottomSide : null,
        topOffset:
          typeof stored.topOffset === "number" && Number.isFinite(stored.topOffset)
            ? Math.max(0, Math.min(1, stored.topOffset))
            : 0,
      };
    }
  } catch {
    // Start in the header's left lane, beside the logo, if storage is unavailable or invalid.
  }
  return {
    pinned: false,
    position: null,
    relative: null,
    edge: "top",
    side: "left",
    bottomSide: null,
    // 0 starts a left-docked dock at the logo's side of its lane
    topOffset: 0,
  };
}

function savePlacement(placement: Placement) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(placement));
  } catch {
    // Moving the dock still works for the current session.
  }
}

/** A personal placement preference; the instance still selects the interface theme. */
export function FusionDock({ children }: { children: ReactNode }) {
  const [placement, setPlacement] = useState(readPlacement);
  const [dragging, setDragging] = useState(false);
  const [snapPreview, setSnapPreview] = useState<SnapTarget>(null);
  const [headerSlots, setHeaderSlots] = useState<Partial<Record<HeaderSide, HTMLElement>>>({});
  const navRef = useRef<HTMLElement>(null);
  const current = useRef(placement);
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    start: Position;
    original: Placement;
    moved: boolean;
    snap: SnapTarget;
  } | null>(null);
  const keyboardOrigin = useRef<Placement | null>(null);
  // The brand and account actions at full size, last measured while the header wasn't compact
  const fullSize = useRef<{ brand: number; actions: number } | null>(null);
  const suppressClick = useRef(false);
  const instructionsId = useId();
  const dockPlacement =
    placement.edge === "top" ? "top" : placement.edge === "bottom" || !placement.position ? "bottom" : "floating";
  const headerSlot = headerSlots[placement.side] ?? headerSlots.left;

  const update = (next: Placement, persist = true) => {
    current.current = next;
    setPlacement(next);
    if (persist) savePlacement(next);
  };
  const fit = (position: Position): Position => {
    const nav = navRef.current;
    return {
      left: Math.max(MARGIN, Math.min(position.left, window.innerWidth - (nav?.offsetWidth ?? 0) - MARGIN)),
      top: Math.max(MARGIN, Math.min(position.top, window.innerHeight - (nav?.offsetHeight ?? 0) - MARGIN)),
    };
  };
  const measuredPosition = (): Position => {
    const rect = navRef.current?.getBoundingClientRect();
    return { left: rect?.left ?? MARGIN, top: rect?.top ?? MARGIN };
  };
  const travel = () => ({
    left: Math.max(0, window.innerWidth - (navRef.current?.offsetWidth ?? 0) - MARGIN * 2),
    top: Math.max(0, window.innerHeight - (navRef.current?.offsetHeight ?? 0) - MARGIN * 2),
  });
  const relativePosition = (position: Position): Position => {
    const available = travel();
    return {
      left: available.left > 0 ? (position.left - MARGIN) / available.left : 0,
      top: available.top > 0 ? (position.top - MARGIN) / available.top : 0,
    };
  };
  const topDockWidth = (
    reserveGrip = false,
    compact = headerSlot?.closest<HTMLElement>(".shell-header")?.dataset.headerCompact === "true",
  ) => {
    const buttons = navRef.current?.querySelectorAll("button:not([data-dock-control])").length ?? 3;
    const controls = current.current.pinned && !reserveGrip ? 0 : 2;
    return compact
      ? buttons * 28 + controls * 18 + (buttons + controls - 1) + 8
      : buttons * (window.innerWidth <= 540 ? 42 : 50) + controls * 22 + (buttons + controls - 1) * 2 + 12;
  };
  const topLaneBounds = (side: HeaderSide) => headerSlots[side]?.getBoundingClientRect();
  const nearHeaderSlot = (x: number, y: number): HeaderSide | null => {
    for (const side of ["left", "right"] as const) {
      const bounds = topLaneBounds(side);
      if (!bounds || y < bounds.top - 8 || y > bounds.bottom + 8) continue;
      // Overshooting a lane's outer end - onto the logo, or the account actions -
      // still docks there; endDrag clamps the dock to that end of the lane.
      const from = side === "left" ? 0 : bounds.left;
      const to = side === "left" ? bounds.right : window.innerWidth;
      if (x >= from && x <= to) return side;
    }
    return null;
  };
  const snapAtPointer = (x: number, y: number): SnapTarget =>
    nearHeaderSlot(x, y) ??
    (y >= window.innerHeight - Math.max(56, (navRef.current?.offsetHeight ?? 0) + 16) ? "bottom" : null);
  const bottomMagnet = (position: Position): HeaderSide | null => {
    const sidebar = navRef.current?.closest(".modern-shell")?.querySelector(".shell-sidebar-slot");
    const leftInset = (sidebar?.getBoundingClientRect().left ?? 0) + 12;
    if (Math.abs(position.left - leftInset) <= 32) return "left";
    const rightInset = window.innerWidth - (navRef.current?.offsetWidth ?? 0) - 12;
    return Math.abs(position.left - rightInset) <= 32 ? "right" : null;
  };

  useLayoutEffect(() => {
    setHeaderSlots({
      left: document.querySelector<HTMLElement>('[data-fusion-dock-slot="left"]') ?? undefined,
      right: document.querySelector<HTMLElement>('[data-fusion-dock-slot="right"]') ?? undefined,
    });
  }, []);

  useLayoutEffect(() => {
    const shell = navRef.current?.closest<HTMLElement>(".modern-shell");
    shell?.setAttribute("data-dock-placement", dockPlacement);
    const bounds = navRef.current?.getBoundingClientRect();
    const sidebarWidth = shell
      ? Number.parseFloat(getComputedStyle(shell).getPropertyValue("--shell-sidebar-width"))
      : 256;
    shell?.setAttribute(
      "data-dock-over-call",
      String(dockPlacement === "bottom" && !!bounds && bounds.left < sidebarWidth - 12),
    );
    // snapped into a bottom corner, the dock sits in that side's column (shell.css)
    shell?.setAttribute(
      "data-dock-corner",
      dockPlacement === "bottom" && placement.bottomSide ? placement.bottomSide : "none",
    );
    window.dispatchEvent(new Event("shell-dock-layout-change"));
    return () => {
      shell?.removeAttribute("data-dock-placement");
      shell?.removeAttribute("data-dock-over-call");
      shell?.removeAttribute("data-dock-corner");
    };
  }, [dockPlacement, headerSlot, placement.position, placement.bottomSide]);

  useLayoutEffect(() => {
    const header = headerSlot?.closest<HTMLElement>(".shell-header");
    const nav = navRef.current;
    if (!header || !nav) return;
    const brand = header.querySelector<HTMLElement>(".shell-wordmark");
    const actions = header.querySelector<HTMLElement>(".shell-header-actions");
    const measure = () => {
      const style = getComputedStyle(header);
      const gap = Number.parseFloat(style.columnGap) || 0;
      const available =
        header.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      const brandWidth = brand?.getBoundingClientRect().width ?? 0;
      const actionsWidth = actions?.getBoundingClientRect().width ?? 0;
      const docked = current.current.edge === "top" ? current.current.side : null;
      const hasTopDock = docked !== null || dragging;
      const wasCompact = header.dataset.headerCompact === "true";
      if (!wasCompact) fullSize.current = { brand: brandWidth, actions: actionsWidth };
      const full = fullSize.current ?? { brand: brandWidth, actions: actionsWidth };
      // The dock's lane holds it with room to slide along. Reserve the grip even
      // while locked so locking cannot change layouts.
      const dockLane = (compactDock: boolean) => topDockWidth(true, compactDock) + (compactDock ? 0 : 48);
      // Five tracks: brand, left lane, command, right lane, account actions.
      // Before the command gets too narrow to read, the dock and account actions shrink
      // instead. The command keeps its width through that switch rather than jumping
      // wider, and growing back needs more room than shrinking did, so it can't flicker.
      const fullRoom = available - full.brand - full.actions - dockLane(false) - gap * 4;
      const compact = hasTopDock && fullRoom < READABLE_COMMAND + (wasCompact ? 48 : 0);
      // while dragging, each lane holds a drop area
      const lane = (side: HeaderSide) => (dragging ? (compact ? 36 : 48) : docked === side ? dockLane(compact) : 0);
      const room = available - brandWidth - actionsWidth - gap * 4;
      const command = Math.max(32, Math.min(compact ? READABLE_COMMAND : 610, room - lane("left") - lane("right")));
      // Centred while both sides fit, then slid just clear of the fuller side, so it
      // only narrows once neither lane has room to spare.
      const centredLane = (available - command) / 2 - brandWidth - gap * 2;
      const leftLane = Math.max(lane("left"), Math.min(centredLane, room - command - lane("right")));
      const rows = hasTopDock || command >= READABLE_COMMAND ? "1" : "2";
      header.dataset.headerRows = rows;
      header.dataset.headerCompact = String(compact);
      header.dataset.commandCentred = String(rows === "2" || Math.abs(leftLane - centredLane) < 0.5);
      header.style.setProperty("--fusion-command-width", `${rows === "1" ? command : Math.min(610, available)}px`);
      header.style.setProperty("--fusion-lane-left", `${rows === "1" ? leftLane : 0}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [header, nav, brand, actions]) if (element) observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [headerSlot, placement.edge, placement.side, placement.pinned, dragging]);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const workspace = nav?.closest(".modern-shell")?.querySelector(".shell-workspace");
    const fitInViewport = () => {
      const previous = current.current;
      const sidebar = workspace?.querySelector(".shell-sidebar-slot")?.getBoundingClientRect();
      const sidebarWidth = sidebar?.width || window.innerWidth;
      // Read the visible sidebar, including responsive widths and later resizing.
      // This also lets the dock expand naturally when the sidebar is closed.
      nav?.style.setProperty("--dock-sidebar-width", `${Math.max(0, sidebarWidth - 24)}px`);
      if (!previous.position || previous.edge === "top" || drag.current) return;
      const available = travel();
      const position = fit(
        previous.edge === "bottom" && previous.bottomSide
          ? {
              left:
                previous.bottomSide === "left"
                  ? (sidebar?.left ?? 0) + 12
                  : window.innerWidth - (nav?.offsetWidth ?? 0) - 12,
              top: window.innerHeight - (nav?.offsetHeight ?? 0) - 12,
            }
          : previous.relative
            ? {
                left: MARGIN + previous.relative.left * available.left,
                top:
                  previous.edge === "bottom"
                    ? window.innerHeight - (navRef.current?.offsetHeight ?? 0) - 12
                    : MARGIN + previous.relative.top * available.top,
              }
            : previous.position,
      );
      if (!previous.relative || position.left !== previous.position.left || position.top !== previous.position.top)
        update({ ...previous, position, relative: previous.relative ?? relativePosition(position) });
    };
    fitInViewport();
    const observer = new ResizeObserver(fitInViewport);
    if (nav) observer.observe(nav);
    if (workspace) observer.observe(workspace);
    let observedSidebar: Element | null = null;
    const observeSidebar = () => {
      const sidebar = workspace?.querySelector(".shell-sidebar-slot") ?? null;
      if (observedSidebar && observedSidebar !== sidebar) observer.unobserve(observedSidebar);
      if (sidebar) observer.observe(sidebar);
      observedSidebar = sidebar;
      fitInViewport();
    };
    observeSidebar();
    const sidebarChanges = new MutationObserver(observeSidebar);
    if (workspace) sidebarChanges.observe(workspace, { childList: true });
    window.addEventListener("resize", fitInViewport);
    return () => {
      observer.disconnect();
      sidebarChanges.disconnect();
      window.removeEventListener("resize", fitInViewport);
    };
  }, [placement.position, placement.pinned, placement.edge, placement.bottomSide, headerSlot]);

  const endDrag = (cancel: boolean, requestedLeft?: number, pointerX?: number) => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    if (navRef.current?.hasPointerCapture(active.pointerId)) navRef.current.releasePointerCapture(active.pointerId);
    if (cancel) update(active.original);
    else if (active.moved && (active.snap === "left" || active.snap === "right")) {
      const lane = topLaneBounds(active.snap);
      const available = Math.max(0, (lane?.width ?? 0) - topDockWidth());
      // The floating dock can be wider than its header form. Use the pointer's
      // requested position so its viewport clamp cannot block a lane endpoint.
      // A drop area narrower than the dock places it by where the pointer is along it;
      // its last 8px at either end count as that end.
      const offset =
        available > 0
          ? ((requestedLeft ?? current.current.position?.left ?? 0) - (lane?.left ?? 0)) / available
          : lane?.width && pointerX !== undefined
            ? (pointerX - lane.left - 8) / Math.max(1, lane.width - 16)
            : 0;
      update({
        ...current.current,
        edge: "top",
        side: active.snap,
        topOffset: Math.max(0, Math.min(1, offset)),
        bottomSide: null,
        position: null,
        relative: null,
      });
      requestAnimationFrame(() =>
        navRef.current?.querySelector<HTMLButtonElement>("[data-dock-grip]")?.focus({ preventScroll: true }),
      );
    } else if (active.moved && current.current.position) {
      const position = fit(current.current.position);
      update({
        ...current.current,
        edge: active.snap === "bottom" ? "bottom" : null,
        bottomSide: active.snap === "bottom" ? bottomMagnet(position) : null,
        position,
        relative: relativePosition(position),
      });
    }
    setDragging(false);
    setSnapPreview(null);
    if (active.moved) {
      suppressClick.current = true;
      // A pointer drag ends with a click in some browsers. It must not navigate.
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    }
  };
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      endDrag(true);
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (current.current.pinned || event.button !== 0 || !event.isPrimary) return;
    const target = event.target as HTMLElement;
    // Portalled item menus bubble through this component in React, but their
    // clicks select menu actions rather than starting a navigation drag.
    if (!event.currentTarget.contains(target)) return;
    const grip = target.closest<HTMLButtonElement>("[data-dock-grip]");
    if (target.closest("button") && !grip) return;
    event.preventDefault();
    keyboardOrigin.current = null;
    grip?.focus({ preventScroll: true });
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      start: measuredPosition(),
      original: current.current,
      moved: false,
      snap: null,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const togglePin = () => {
    endDrag(true);
    keyboardOrigin.current = null;
    update({
      ...current.current,
      pinned: !current.current.pinned,
      // Removing the controls changes the width. Keep its current coordinate,
      // then calculate a new relative position using the resulting width.
      position: current.current.position ? measuredPosition() : null,
      relative: null,
    });
    requestAnimationFrame(() => {
      const target = current.current.pinned
        ? navRef.current
        : navRef.current?.querySelector<HTMLButtonElement>("[data-dock-grip]");
      target?.focus({ preventScroll: true });
    });
  };
  const reset = () => {
    if (current.current.pinned) return;
    endDrag(true);
    keyboardOrigin.current = null;
    update({ ...current.current, position: null, relative: null, edge: "bottom", bottomSide: null });
  };
  const snapToTop = (side: HeaderSide) => {
    if (current.current.pinned || !headerSlots[side]) return;
    endDrag(true);
    keyboardOrigin.current = null;
    update({
      ...current.current,
      edge: "top",
      side,
      topOffset: 0,
      bottomSide: null,
      position: null,
      relative: null,
    });
    requestAnimationFrame(() =>
      navRef.current?.querySelector<HTMLButtonElement>("[data-dock-grip]")?.focus({ preventScroll: true }),
    );
  };

  const content = (
    <nav
      ref={navRef}
      className="shell-dock"
      data-movable-dock
      data-pinned={placement.pinned}
      data-dragging={dragging || undefined}
      data-docked={placement.edge ?? undefined}
      data-dock-side={placement.edge === "top" ? placement.side : undefined}
      data-bottom-align={placement.edge === "bottom" ? (placement.bottomSide ?? undefined) : undefined}
      data-snap-preview={snapPreview ?? undefined}
      aria-label="Main navigation"
      aria-describedby={placement.pinned ? instructionsId : undefined}
      tabIndex={placement.pinned ? 0 : undefined}
      onKeyDown={(event) => {
        // A focused item's context menu belongs to that item. The dock's own
        // keyboard menu is for the navigation container itself.
        if (event.target !== event.currentTarget) return;
        if (!current.current.pinned || !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")))
          return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        event.currentTarget.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: bounds.left + bounds.width / 2,
            clientY: bounds.top + bounds.height / 2,
            button: 2,
          }),
        );
      }}
      style={
        placement.edge === "top"
          ? { left: `${placement.topOffset * 100}%`, transform: `translateX(${-placement.topOffset * 100}%)` }
          : placement.position
            ? placement.edge === "bottom"
              ? { left: placement.position.left, top: "auto", bottom: 12, transform: "none" }
              : { left: placement.position.left, top: placement.position.top, bottom: "auto", transform: "none" }
            : undefined
      }
      onPointerDown={onPointerDown}
      onPointerMove={(event) => {
        const active = drag.current;
        if (!active || active.pointerId !== event.pointerId) return;
        const dx = event.clientX - active.x,
          dy = event.clientY - active.y;
        if (!active.moved && Math.hypot(dx, dy) < 4) return;
        active.moved = true;
        active.snap = snapAtPointer(event.clientX, event.clientY);
        setDragging(true);
        setSnapPreview(active.snap);
        update(
          {
            pinned: active.original.pinned,
            position: fit({ left: active.start.left + dx, top: active.start.top + dy }),
            relative: null,
            edge: null,
            side: active.original.side,
            bottomSide: null,
            topOffset: active.original.topOffset,
          },
          false,
        );
      }}
      onPointerUp={(event) => {
        const active = drag.current;
        if (active?.pointerId !== event.pointerId) return;
        // The first movement reveals the drop areas. Recheck after they render
        // so a single coalesced pointer movement can still snap on release.
        if (active.moved) active.snap = snapAtPointer(event.clientX, event.clientY);
        endDrag(false, active.start.left + event.clientX - active.x, event.clientX);
      }}
      onPointerCancel={() => endDrag(true)}
      onLostPointerCapture={() => endDrag(true)}
      onClickCapture={(event) => {
        if (suppressClick.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      {!placement.pinned && (
        <button
          type="button"
          data-dock-control
          data-dock-grip
          aria-label="Move navigation dock"
          aria-describedby={instructionsId}
          aria-disabled={placement.pinned}
          title={
            placement.pinned
              ? "Unlock the dock to move it"
              : "Drag beside the command bar or along the bottom edge. Double-click to centre at the bottom."
          }
          onDoubleClick={reset}
          onBlur={() => {
            keyboardOrigin.current = null;
          }}
          onKeyDown={(event) => {
            if (current.current.pinned) return;
            const moves: Record<string, Position> = {
              ArrowLeft: { left: -1, top: 0 },
              ArrowRight: { left: 1, top: 0 },
              ArrowUp: { left: 0, top: -1 },
              ArrowDown: { left: 0, top: 1 },
            };
            const direction = moves[event.key];
            if (direction) {
              event.preventDefault();
              keyboardOrigin.current ??= current.current;
              const step = event.shiftKey ? 40 : 10;
              if (current.current.edge === "top" && direction.top === 0) {
                const available =
                  (topLaneBounds(current.current.side)?.width ?? 0) - (navRef.current?.offsetWidth ?? 0);
                if (available > 0)
                  update({
                    ...current.current,
                    topOffset: Math.max(
                      0,
                      Math.min(1, current.current.topOffset + (direction.left * step) / available),
                    ),
                  });
                return;
              }
              const position = measuredPosition();
              update({
                pinned: current.current.pinned,
                relative: null,
                edge: current.current.edge === "bottom" && direction.top === 0 ? "bottom" : null,
                side: current.current.side,
                bottomSide: null,
                topOffset: current.current.topOffset,
                position: fit({
                  left: position.left + direction.left * step,
                  top: position.top + direction.top * step,
                }),
              });
            } else if (event.key === "Home") {
              event.preventDefault();
              reset();
            } else if (event.key === "End" && headerSlot) {
              event.preventDefault();
              snapToTop(event.shiftKey ? "right" : "left");
            } else if (event.key === "Escape" && keyboardOrigin.current) {
              event.preventDefault();
              update(keyboardOrigin.current);
              keyboardOrigin.current = null;
            } else if (event.key === "Enter") {
              event.preventDefault();
              keyboardOrigin.current = null;
            }
          }}>
          <GripVertical size={15} aria-hidden />
        </button>
      )}
      {children}
      {!placement.pinned && (
        <button
          type="button"
          data-dock-control
          data-dock-lock
          aria-label="Lock navigation dock"
          title="Lock dock position"
          onClick={togglePin}>
          <LockKeyholeOpen size={14} aria-hidden />
        </button>
      )}
      <span id={instructionsId} className="sr-only">
        {placement.pinned ? (
          "Navigation is locked. Right-click or press Shift F10 for Undock or Cancel. Undock restores the movement controls in this position."
        ) : (
          <>
            Drag anywhere in the available header space, or along the bottom. Arrow keys move; Shift moves further. Home
            centres at the bottom; End docks left of the command bar; Shift End docks right. Enter saves; Escape
            cancels. The lock prevents all movement.
          </>
        )}
      </span>
    </nav>
  );
  const navigation = (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={!placement.pinned}>
        {content}
      </ContextMenuTrigger>
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = current.current.pinned
            ? navRef.current
            : navRef.current?.querySelector<HTMLButtonElement>("[data-dock-grip]");
          target?.focus({ preventScroll: true });
        }}>
        <ContextMenuItem
          onSelect={() => {
            if (current.current.pinned) togglePin();
          }}>
          Undock
        </ContextMenuItem>
        <ContextMenuItem>Cancel</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
  // Keep the portal host unchanged during a drag; switch sides only after release.
  return (
    <>
      {headerSlot ? createPortal(navigation, headerSlot) : navigation}
      {dragging &&
        createPortal(
          <span
            data-dock-bottom-guide
            data-active={snapPreview === "bottom" || undefined}
            className="shell-dock-bottom-guide"
            aria-hidden="true"
          />,
          document.body,
        )}
      {dragging &&
        (["left", "right"] as const).map(
          (side) =>
            headerSlots[side] &&
            createPortal(
              <span
                data-dock-drop-area={side}
                data-active={snapPreview === side || undefined}
                className="shell-dock-drop-area"
                aria-hidden="true"
              />,
              headerSlots[side],
              `dock-drop-${side}`,
            ),
        )}
    </>
  );
}
