import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { Dock, DoorOpen, Gamepad2, Maximize2, MoveDiagonal2 } from "lucide-react";
import { toast } from "sonner";
import { api, toApiErrorResponse, type IActivitySession } from "@refract-chat/sdk";

import { useLivekit } from "../../contexts/LivekitContext";
import { useActivitySession } from "../../hooks/useActivitySession";
import { useChannel } from "../../hooks/useChannels";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useElementSize } from "../../hooks/useElementSize";
import { useFloatingWindow } from "../../hooks/useFloatingWindow";
import { useLiveChannel } from "../../hooks/useLiveChannels";
import { useOpenConversation } from "../../hooks/useOpenConversation";
import { usePopOuts } from "../../hooks/usePopOut";
import { activityFrame, activitySessions, activitySlots, type ActivityFrameTarget } from "../../lib/activities";
import type { CallDrag } from "../../lib/callDrop";
import { callContentFocus } from "../../lib/callContentFocus";
import { callBarAnchor, dockAnchor, dockedStreamAnchor } from "../../lib/floatingPlayer";
import { popOutKey, popOuts } from "../../lib/popOut";
import { resolvePublicAppUrl } from "../../lib/storage";
import { cn } from "../ui/utils";
import { ActivityFrame } from "./ActivityFrame";
import { ActivityPeople, useDescribeActivityUser } from "./ActivityTile";

const POSITION_STORAGE_KEY = "refract:activity-window-position";
const DOCKED_STORAGE_KEY = "refract:activity-window-docked";
/** the size a page is laid out at before a stage has ever shown it */
const DEFAULT_PAGE = { width: 960, height: 540 };

const controlButtonClass =
  "rounded-md p-1.5 text-white/80 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:opacity-60";

type Movable = HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };

/**
 * Whether this browser moves an element to another place in the document
 * intact (`moveBefore`), a frame's page included, rather than loading the page
 * again. Everything current but Safari does.
 */
const canMovePages = () => typeof (Element.prototype as Partial<Movable>).moveBefore === "function";

/** put the page in `into`, intact where the browser can */
function movePage(page: HTMLElement, into: HTMLElement) {
  if (page.parentElement === into) return;
  const target = into as Movable;
  if (page.isConnected && target.moveBefore) {
    try {
      target.moveBefore(page, null);
      return;
    } catch {
      // somewhere it can't be moved intact: placed the ordinary way
    }
  }
  into.appendChild(page);
}

interface StageBox {
  left: number;
  top: number;
  width: number;
  height: number;
  /** the tile's own rounded corners, beneath the page */
  radius: number;
}

const sameBox = (a: StageBox | null, b: DOMRect) =>
  !!a && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

/** the inside of the tile's rounded bottom corners, so the page doesn't poke out of them */
function innerRadius(slot: HTMLElement): number {
  const tile = slot.closest<HTMLElement>("[data-stage-tile]");
  if (!tile) return 0;
  const style = getComputedStyle(tile);
  return Math.max(0, parseFloat(style.borderBottomLeftRadius) - parseFloat(style.borderBottomWidth)) || 0;
}

/**
 * The page of the activity this person has open in their call, for as long
 * as they have it open, wherever they are in the app.
 *
 * The call's stage unmounts whenever its call is off screen, and a frame
 * removed from the document loses its page. So the frame is this host's, held
 * in an element of its own that React never moves. While a stage offers its
 * activity tile's slot, that element is moved into the slot, intact
 * (`moveBefore`), and moved back out before the stage goes. Away from the
 * call it is a mini window like a stream's: dragged about, docked on the call
 * bar, and back to the activity with a click. Dropped on a conversation, the
 * call opens beside it.
 *
 * A browser that can't move it intact (Safari) keeps it here and lays it over
 * the slot instead, raised above the stage in full screen.
 */
export function ActivityHost() {
  const { connectedChannelId, isConnected, isLoading, connectionState } = useLivekit();
  // in the call, or on the way back into it after the connection dropped; it closes with the call
  const inCall = connectedChannelId != null && (isConnected || isLoading || connectionState !== "disconnected");
  const session = useActivitySession(inCall ? connectedChannelId : null);
  const currentUser = useCurrentUser();
  // packaged activities are on the instance's own site; the desktop app reaches it by its server address
  const target = session ? activityFrame(session.activity.url, resolvePublicAppUrl(), session.instance) : null;
  if (!session || !target || !currentUser || !session.participantIds.includes(currentUser.id)) return null;
  return <HostedActivity key={session.id} session={session} target={target} userId={currentUser.id} />;
}

function HostedActivity({
  session,
  target,
  userId,
}: {
  session: IActivitySession;
  target: ActivityFrameTarget;
  userId: number;
}) {
  const openConversation = useOpenConversation();
  const channel = useChannel(session.channelId);
  const call = useLiveChannel(session.channelId);
  const describe = useDescribeActivityUser(channel?.serverId ?? call?.serverId ?? undefined);
  const participants = session.participantIds.map(describe);
  const { name } = session.activity;
  const [leaving, setLeaving] = useState(false);

  const movable = useMemo(canMovePages, []);
  const offered = useSyncExternalStore(activitySlots.subscribe, activitySlots.get);
  const slot = offered?.sessionId === session.id ? offered : null;
  // popped out into a window of its own (desktop app), where its page is shown instead of here or on the stage
  const popOut = popOutKey({ kind: "activity", channelId: session.channelId, sessionId: session.id });
  const popped = usePopOuts().find((entry) => entry.key === popOut) ?? null;
  const mode = popped ? "popped" : slot ? (slot.visible ? "stage" : "waiting") : "floating";
  const floats = mode === "floating";
  // in the stage's slot itself, rather than laid over it from here
  const inSlot = movable && !!slot;

  // The page: the frame's own element, never one React places, so it can be
  // moved between the stage and here without its page loading again.
  const [page] = useState(() => {
    const element = document.createElement("div");
    element.setAttribute("data-activity-page", "");
    element.style.cssText = "position:absolute;inset:0";
    return element;
  });
  const box = useRef<HTMLDivElement | null>(null);
  const [measureMini, mini] = useElementSize<HTMLDivElement>();
  const miniBox = useCallback(
    (element: HTMLDivElement | null) => {
      box.current = element;
      measureMini(element);
    },
    [measureMini],
  );
  // Moved as soon as the slots change, not on the next render: a stage
  // withdraws its slot as it unmounts, and the page has to be out of it
  // before the slot leaves the document.
  const place = useCallback(() => {
    // a pop-out window has it while it is open; the page goes into another document, so it loads again there
    if (popOuts.find(popOut)) return;
    const current = activitySlots.get();
    const into = movable && current?.sessionId === session.id ? current.element : box.current;
    if (into) movePage(page, into);
  }, [page, movable, session.id, popOut]);
  useLayoutEffect(() => {
    place();
    const stop = activitySlots.subscribe(place);
    return () => {
      stop();
      page.remove();
    };
  }, [page, place]);
  // into the pop-out window while it is open, and back when it closes
  useLayoutEffect(() => {
    if (!popped) return;
    popped.root.appendChild(page);
    return place;
  }, [popped, page, place]);
  // the activity left, or the call: its window goes too
  useEffect(() => () => popOuts.close(popOut), [popOut]);

  // The stage's slot: its size, kept while the page floats so it is shown
  // smaller rather than laid out again, and laid over, where it can't move.
  // Followed every frame then: the stage moves tiles without resizing them.
  const [stageBox, setStageBox] = useState<StageBox | null>(null);
  useLayoutEffect(() => {
    if (!slot) return;
    const measure = () => {
      const rect = slot.element.getBoundingClientRect();
      setStageBox((current) =>
        sameBox(current, rect)
          ? current
          : {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              radius: movable ? 0 : innerRadius(slot.element),
            },
      );
    };
    measure();
    if (movable) {
      const observer = new ResizeObserver(measure);
      observer.observe(slot.element);
      return () => observer.disconnect();
    }
    let frame = 0;
    const follow = () => {
      measure();
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [slot, movable]);
  const pageSize = stageBox && stageBox.width > 0 && stageBox.height > 0 ? stageBox : DEFAULT_PAGE;

  const back = async () => {
    // the stage shows the activity again, wherever the call was left
    if (await openConversation(session.channelId, undefined, { preserveSplit: true }))
      callContentFocus.request(session.channelId, { kind: "activity", sessionId: session.id });
  };
  const leave = async () => {
    setLeaving(true);
    try {
      const { session: next } = await api.activity.leave(session.channelId);
      activitySessions.set(session.channelId, next);
    } catch (error) {
      toast.error(toApiErrorResponse(error).message || "That didn't work. Try again.");
    } finally {
      setLeaving(false);
    }
  };

  // docked, it sits on the call bar, or on a stream's player docked there
  const bar = useSyncExternalStore(callBarAnchor.subscribe, callBarAnchor.get).rect;
  const dockedStream = useSyncExternalStore(dockedStreamAnchor.subscribe, dockedStreamAnchor.get).rect;
  const anchor = dockAnchor(dockedStream, bar);
  const callDrag = useMemo<CallDrag>(
    () => ({ channelId: session.channelId, content: { kind: "activity", sessionId: session.id }, label: name }),
    [session.channelId, session.id, name],
  );
  const window_ = useFloatingWindow({
    positionKey: POSITION_STORAGE_KEY,
    dockedKey: DOCKED_STORAGE_KEY,
    anchor,
    resizable: true,
    onActivate: () => void back(),
    activateOnClick: true,
    callDrag,
    active: floats,
  });
  const host = window_.ref;

  // The mini window only shows the page: keys pressed while it is small
  // would go to something the person can't see, push to talk included.
  useLayoutEffect(() => {
    const frame = page.querySelector("iframe");
    if (floats && frame && document.activeElement === frame) frame.blur();
  }, [floats, page]);

  // Laid over the stage, in full screen: the stage is then in the browser's
  // top layer, above everything outside it, so the host raises itself there
  // too, after the stage.
  const overlaid = mode === "stage" && !inSlot;
  useLayoutEffect(() => {
    const element = host.current;
    if (!overlaid || !slot || !element || typeof element.showPopover !== "function") return;
    let raised = false;
    const follow = () => {
      const inside = !!document.fullscreenElement?.contains(slot.element);
      if (inside && !raised) {
        element.setAttribute("popover", "manual");
        element.showPopover();
        raised = true;
      } else if (!inside && raised) {
        element.hidePopover();
        element.removeAttribute("popover");
        raised = false;
      }
    };
    follow();
    document.addEventListener("fullscreenchange", follow);
    return () => {
      document.removeEventListener("fullscreenchange", follow);
      if (raised) {
        element.hidePopover();
        element.removeAttribute("popover");
      }
    };
  }, [overlaid, slot, host]);

  // and the stage draws its controls over the page here, where the page can't cover them
  const overlay = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!overlaid) return;
    activitySlots.setOverlay(overlay.current);
    return () => activitySlots.setOverlay(null);
  }, [overlaid]);

  // shown smaller as a mini window, centred, so its page keeps its layout
  const scale = floats && mini.width > 0 ? Math.min(mini.width / pageSize.width, mini.height / pageSize.height) : 1;
  const pageStyle: CSSProperties = floats
    ? {
        width: pageSize.width,
        height: pageSize.height,
        left: (mini.width - pageSize.width * scale) / 2,
        top: (mini.height - pageSize.height * scale) / 2,
        transform: `scale(${scale})`,
        transformOrigin: "0 0",
      }
    : { inset: 0 };
  const over = stageBox ?? { left: 0, top: 0, width: pageSize.width, height: pageSize.height, radius: 0 };
  const style: CSSProperties = floats
    ? window_.style
    : inSlot
      ? { left: 0, top: 0, width: 0, height: 0 }
      : {
          left: over.left,
          top: over.top,
          right: "auto",
          bottom: "auto",
          width: over.width,
          height: over.height,
          borderBottomLeftRadius: over.radius,
          borderBottomRightRadius: over.radius,
        };

  return (
    <div
      ref={host}
      data-activity-host={inSlot ? "slot" : mode}
      data-docked={floats && window_.dockBox ? "true" : undefined}
      role={floats ? "region" : undefined}
      aria-label={
        floats
          ? `${name} activity, picture in picture. Click it or press Enter to go back to it. Arrow keys move it; plus and minus resize it.${anchor ? " Home docks it above the call." : ""}`
          : undefined
      }
      tabIndex={floats ? 0 : undefined}
      {...(floats ? window_.windowProps : {})}
      style={style}
      className={cn(
        "fixed m-0 overflow-hidden border-0 bg-black p-0 text-white",
        floats
          ? "group z-40 aspect-video w-[min(22rem,calc(100vw-2rem))] cursor-pointer touch-none select-none rounded-xl border border-white/20 shadow-2xl active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
          : "z-10",
        (inSlot || mode === "waiting" || mode === "popped") && "invisible pointer-events-none",
      )}>
      {/* where the page is while it is here; it moves into the stage's slot from here */}
      <div ref={miniBox} className="absolute inset-0 overflow-hidden" />
      {createPortal(
        <div className={cn("absolute", floats && "pointer-events-none")} style={pageStyle}>
          <ActivityFrame
            session={session}
            target={target}
            self={describe(userId)}
            participants={participants}
            onClose={() => void leave()}
            fullscreen={popped ? undefined : slot?.fullscreen}
            hostWindow={popped?.window}
          />
        </div>,
        page,
      )}

      {floats && (
        <>
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-1.5 bg-gradient-to-b from-black/70 to-transparent px-2.5 pb-5 pt-2 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            <Gamepad2 size={13} className="shrink-0 text-primary" strokeWidth={2.4} aria-hidden />
            <span className="truncate text-xs font-medium text-white/90">{name}</span>
            <ActivityPeople people={participants} />
          </div>
          <div
            role="toolbar"
            aria-label={`${name} activity controls`}
            className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-white/20 bg-black/70 px-1.5 py-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
            <button
              type="button"
              onClick={() => void back()}
              className={controlButtonClass}
              title="Back to the activity"
              aria-label="Back to the activity">
              <Maximize2 size={16} />
            </button>
            {anchor && !window_.dockBox && (
              <button
                type="button"
                className={controlButtonClass}
                title="Dock above call"
                aria-label="Dock above call"
                onClick={window_.dock}>
                <Dock size={16} />
              </button>
            )}
            <button
              type="button"
              disabled={leaving}
              onClick={() => void leave()}
              className={controlButtonClass}
              title="Leave the activity"
              aria-label="Leave the activity">
              <DoorOpen size={16} />
            </button>
          </div>
          <button
            type="button"
            aria-label="Resize activity window"
            title="Drag to resize; arrow keys also resize"
            className="absolute bottom-0 right-0 cursor-nwse-resize rounded-tl-md bg-black/60 p-1 text-white/70 opacity-0 group-hover:opacity-100 focus:opacity-100"
            {...window_.resizeHandleProps}>
            <MoveDiagonal2 size={15} />
          </button>
        </>
      )}
      <div ref={overlay} data-activity-overlay className="pointer-events-none absolute inset-0 *:pointer-events-auto" />
    </div>
  );
}
