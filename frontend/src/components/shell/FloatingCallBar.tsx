import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type PointerEvent,
} from "react";
import {
  CornerDownLeft,
  Gamepad2,
  GripVertical,
  Headphones,
  HeadphoneOff,
  Lock,
  LockOpen,
  Mic,
  MicOff,
  MonitorCog,
  MonitorUp,
  MonitorX,
  Music2,
  PanelBottom,
  PhoneOff,
  SignalHigh,
  SignalLow,
  SignalMedium,
  Video,
  VideoOff,
} from "lucide-react";

import { useLivekit } from "../../contexts/LivekitContext";
import { useUserLookup } from "../../hooks/useUsers";
import { useDisplayName } from "../../hooks/useDisplayName";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useOpenConversation } from "../../hooks/useOpenConversation";
import { useLiveChannel } from "../../hooks/useLiveChannels";
import {
  CALL_BOX_STORAGE_KEY,
  fitCallBox,
  isNearCallBoxSlot,
  parseCallBoxPlacement,
  type CallBoxPlacement,
} from "../../lib/callBox";
import { callName, callStatus, callTitle, canUseCallSoundboard, hasCall } from "../../lib/callBar";
import { callBarAnchor } from "../../lib/floatingPlayer";
import { useHeldMute } from "../../lib/micPipeline";
import { callDrop, type CallDrag } from "../../lib/callDrop";
import { pingQuality, voicePing } from "../../lib/voicePing";
import { ActivityLauncher } from "../activities/ActivityLauncher";
import { CallAudioMenuItems } from "../CallAudioMenuItems";
import { CallStatsPopover } from "./CallStatsPopover";
import { ScreenShareContextMenu } from "../ScreenShareContextMenu";
import { ScreenShareSettingsPopover, SoundboardPopover } from "../CallPopovers";
import { UserAvatar } from "../UserAvatar";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "../ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { useChannel } from "../../hooks/useChannels";
import { useConversations } from "../../hooks/useConversations";
import { usePermissions } from "../../hooks/usePermissions";
import { useCallSoundboard } from "../../hooks/useCallSoundboard";
import "./modern-voice.css";

type Position = { left: number; top: number };

function readPlacement(): CallBoxPlacement {
  try {
    return parseCallBoxPlacement(localStorage.getItem(CALL_BOX_STORAGE_KEY));
  } catch {
    return parseCallBoxPlacement(null);
  }
}

function savePlacement(placement: CallBoxPlacement) {
  try {
    localStorage.setItem(CALL_BOX_STORAGE_KEY, JSON.stringify(placement));
  } catch {
    // it still moves for this session
  }
}

function subscribeFullscreen(onChange: () => void) {
  document.addEventListener("fullscreenchange", onChange);
  return () => document.removeEventListener("fullscreenchange", onChange);
}

/**
 * One of the panel's icon buttons, named by a tooltip. The rest of its props
 * go to the button, so a popover or menu can use it as its trigger.
 */
function CallButton({
  label,
  tooltip = label,
  ...props
}: Omit<ComponentProps<"button">, "aria-label" | "title"> & {
  label: string;
  /** what the tooltip says, where that is more than the button's name */
  tooltip?: string;
}) {
  return (
    <Tooltip delayDuration={200} disableHoverableContent>
      <TooltipTrigger asChild>
        {/* a disabled button gets no pointer events, so the browser shows its title instead */}
        <button type="button" {...props} aria-label={label} title={props.disabled ? tooltip : undefined} />
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={5}
        className="modern-call-tooltip border border-border bg-popover text-popover-foreground">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The call's persistent control surface; the call itself stays in
 * CallRoom (components/LiveKitBridge).
 *
 * From the bottom up: the call's title, which returns to it when clicked and
 * moves the panel when dragged; mute, deafen and leave; then the media row:
 * camera, soundboard, screen and activities.
 *
 * The panel docks in its slot above the navigation dock. Dragged by its title
 * it floats wherever it is dropped, and docks again when dropped near the
 * slot, double-clicked, or sent home with the Home key, as the navigation dock
 * does. Dropped on a conversation's target, it opens the call beside that
 * conversation and stays where it was.
 *
 * Right-clicking it gives the call's devices and volumes, and the panel's own
 * options (its lock and docking) in a submenu. Right-clicked on the microphone,
 * the menu also switches between voice activity and push to talk.
 */
export function FloatingCallBar() {
  const {
    connectedChannelId,
    connectionState,
    isConnected,
    isLoading,
    roomName,
    participants,
    isMicrophoneEnabled,
    isCameraEnabled,
    isScreenSharing,
    isDeafened,
    toggleMicrophone,
    toggleCamera,
    toggleDeafen,
    stopScreenShare,
    leaveRTC,
  } = useLivekit();
  // push to mute's key is down: the microphone is on, and sending nothing until it comes up
  const heldMute = useHeldMute() && isMicrophoneEnabled;
  const { hasChannelPermission } = usePermissions();
  const privateChannels = useConversations();
  const connectedServerChannel = useChannel(connectedChannelId);
  const { getUserIdByGuid } = useUserLookup();
  const getDisplayName = useDisplayName();
  const currentUser = useCurrentUser();
  const connectedCall = useLiveChannel(connectedChannelId);
  const openConversation = useOpenConversation();
  const activeCall = useRef({ connectedChannelId, isConnected });
  activeCall.current = { connectedChannelId, isConnected };
  useEffect(() => {
    activeCall.current = { connectedChannelId, isConnected };
    return () => {
      activeCall.current = { connectedChannelId: null, isConnected: false };
    };
  }, [connectedChannelId, isConnected]);
  // Successful media starts show their call while preserving the other pane.
  // A delayed start from a previous call must not navigate away from this one.
  const focusCall = () => {
    const isCurrent = () =>
      activeCall.current.isConnected && activeCall.current.connectedChannelId === connectedChannelId;
    if (connectedChannelId != null && isCurrent())
      void openConversation(connectedChannelId, undefined, { preserveSplit: true, isCurrent });
  };
  const ref = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLSpanElement>(null);
  const anchor = useSyncExternalStore(callBarAnchor.subscribe, callBarAnchor.get);
  const ping = useSyncExternalStore(voicePing.subscribe, voicePing.get);
  const fullscreen = useSyncExternalStore(
    subscribeFullscreen,
    () => document.fullscreenElement !== null,
    () => false,
  );
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  // whether the right-click that opened the menu was on the microphone
  const [menuOnMicrophone, setMenuOnMicrophone] = useState(false);
  const microphoneRef = useRef<HTMLButtonElement>(null);
  const [placement, setPlacement] = useState(readPlacement);
  const current = useRef(placement);
  // while dragging: where the panel is, and whether letting go docks it
  const [dragging, setDraggingState] = useState<{ position: Position; docking: boolean } | null>(null);
  const draggingNow = useRef(dragging);
  const setDragging = (next: { position: Position; docking: boolean } | null) => {
    draggingNow.current = next;
    setDraggingState(next);
  };
  // a press on the title that may become a drag, and how to stop listening for it
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    start: Position;
    moved: boolean;
    stop: () => void;
    /** what dropping it on a conversation opens beside it */
    call: CallDrag | null;
  } | null>(null);
  const keyboardOrigin = useRef<CallBoxPlacement | null>(null);
  const lastName = useRef<{ id: number; name: string } | null>(null);

  const floating = dragging !== null || !placement.docked;
  const position = dragging?.position ?? (placement.docked ? null : placement.position);

  const update = useCallback((next: CallBoxPlacement, persist = true) => {
    current.current = next;
    setPlacement(next);
    if (persist) savePlacement(next);
  }, []);

  const channel = connectedServerChannel ?? privateChannels.find((item) => item.id === connectedChannelId);
  // The call's soundboard, its title and whether it shows are lib/callBar's,
  // which local control reports to programs outside the app from the same answers.
  // Keep the call's server available while browsing a different server.
  const callSoundboard = useCallSoundboard(connectedChannelId, channel, hasChannelPermission);
  const name = callName(channel, currentUser?.id);
  if (connectedChannelId != null && name) lastName.current = { id: connectedChannelId, name };
  const title = callTitle(name, lastName.current?.id === connectedChannelId ? lastName.current.name : null, roomName);
  // Fullscreen content owns its controls; the call stays connected underneath,
  // so local control still reports it (hasCall alone, in LocalControlRunner).
  const visible = !fullscreen && hasCall({ connectedChannelId, isConnected, isLoading, connectionState });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!visible || !element) {
      callBarAnchor.setRect(null);
      return;
    }
    const shell = element.closest<HTMLElement>(".modern-shell");
    const measure = () => {
      const { left, top, width, height } = element.getBoundingClientRect();
      callBarAnchor.setRect({ left, top, width, height });
      shell?.style.setProperty("--fusion-call-height", `${height}px`);
    };
    measure();
    // floating, it covers nothing the layout has to keep clear
    shell?.setAttribute("data-call-docked", String(!floating));
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    window.addEventListener("shell-dock-layout-change", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("shell-dock-layout-change", measure);
      callBarAnchor.setRect(null);
      shell?.style.removeProperty("--fusion-call-height");
      shell?.removeAttribute("data-call-docked");
    };
  }, [visible, floating, position?.left, position?.top]);

  // a floating panel stays in the window as it is resized, and as it grows
  useEffect(() => {
    if (!visible || placement.docked || !placement.position) return;
    const element = ref.current;
    const keepInside = () => {
      const saved = current.current;
      if (saved.docked || !saved.position || drag.current || !element) return;
      const fitted = fitCallBox(saved.position, element.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      if (fitted.left !== saved.position.left || fitted.top !== saved.position.top)
        update({ ...saved, position: fitted });
    };
    keepInside();
    const observer = new ResizeObserver(keepInside);
    if (element) observer.observe(element);
    window.addEventListener("resize", keepInside);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", keepInside);
    };
  }, [visible, placement.docked, placement.position, update]);

  const measuredPosition = (): Position => {
    const rect = ref.current?.getBoundingClientRect();
    return { left: rect?.left ?? 0, top: rect?.top ?? 0 };
  };
  const fit = (next: Position) =>
    fitCallBox(next, ref.current?.getBoundingClientRect() ?? { width: 0, height: 0 }, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
  const nearSlot = (next: Position) => {
    const panel = ref.current?.getBoundingClientRect();
    const slot = slotRef.current?.getBoundingClientRect();
    return !!panel && !!slot && isNearCallBoxSlot({ ...next, width: panel.width, height: panel.height }, slot);
  };
  const dock = () => {
    drag.current?.stop();
    drag.current = null;
    setDragging(null);
    keyboardOrigin.current = null;
    update({ ...current.current, docked: true, position: null });
  };
  const endDrag = (cancel: boolean, at?: { clientX: number; clientY: number }) => {
    const active = drag.current;
    if (!active) return;
    active.stop();
    drag.current = null;
    const state = draggingNow.current;
    setDragging(null);
    // dropped on a conversation: the call opens beside it, and the panel stays put
    if (!cancel && active.moved && active.call && at && callDrop.drop(at.clientX, at.clientY)) return;
    if (active.call) callDrop.cancel();
    if (cancel || !active.moved || !state) return;
    if (state.docking) update({ ...current.current, docked: true, position: null });
    else update({ ...current.current, docked: false, position: state.position });
  };

  useEffect(
    () => () => {
      // going mid-drag takes the conversations' drop targets with it
      if (drag.current?.call) callDrop.cancel();
      drag.current?.stop();
    },
    [],
  );

  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      endDrag(true);
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  });

  if (!visible) return null;
  const callServerId = channel?.serverId ?? connectedCall?.serverId;
  // voice only knows the username, so their nickname in the call's server is looked up
  const peers = participants
    .filter((participant) => !participant.isLocal)
    .map((participant) => {
      const fallback = participant.name || participant.identity;
      const userId = getUserIdByGuid(participant.identity);
      return {
        key: participant.identity,
        userId,
        name: userId != null ? getDisplayName(userId, callServerId, fallback) : fallback,
        speaking: participant.isSpeaking || !!participant.isEntranceSoundPlaying,
      };
    });
  // the local participant is left out of the room's list, so you lead the avatars yourself
  const localParticipant = participants.find((participant) => participant.isLocal);
  const self = currentUser
    ? {
        key: "self",
        userId: currentUser.id,
        name: getDisplayName(currentUser.id, callServerId, currentUser.displayName || currentUser.username),
        speaking: !!(localParticipant?.isSpeaking || localParticipant?.isEntranceSoundPlaying),
      }
    : null;
  const avatars = self ? [self, ...peers] : peers;
  // being connected goes without saying; only the in-between states are shown
  const connection = callStatus(isConnected, connectionState);
  const status = connection === "connected" ? null : connection === "reconnecting" ? "Reconnecting" : "Connecting";
  const quality = isConnected && ping != null ? pingQuality(ping) : null;
  const PingIcon = quality === "good" ? SignalHigh : quality === "fair" ? SignalMedium : SignalLow;

  // Only the grip drags; the summary beside it just opens the call. Followed on
  // the window rather than captured: capturing would take the grip's double-click.
  const onGripPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (current.current.locked || event.button !== 0 || !event.isPrimary) return;
    drag.current?.stop();
    const pointerId = event.pointerId;
    const move = (moved: globalThis.PointerEvent) => {
      const active = drag.current;
      if (!active || moved.pointerId !== pointerId) return;
      const dx = moved.clientX - active.x;
      const dy = moved.clientY - active.y;
      if (!active.moved && Math.hypot(dx, dy) < 4) return;
      active.moved = true;
      const next = fit({ left: active.start.left + dx, top: active.start.top + dy });
      setDragging({ position: next, docking: nearSlot(next) });
      if (active.call) callDrop.move(active.call, moved.clientX, moved.clientY);
    };
    const up = (released: globalThis.PointerEvent) => {
      if (released.pointerId === pointerId) endDrag(false, released);
    };
    const cancel = (cancelled: globalThis.PointerEvent) => {
      if (cancelled.pointerId === pointerId) endDrag(true);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    drag.current = {
      pointerId,
      x: event.clientX,
      y: event.clientY,
      start: measuredPosition(),
      moved: false,
      call:
        connectedChannelId != null && isConnected
          ? { channelId: connectedChannelId, content: null, label: "the call" }
          : null,
      stop: () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
      },
    };
  };
  const moveBy = (dx: number, dy: number) => {
    keyboardOrigin.current ??= current.current;
    const from = measuredPosition();
    update({ ...current.current, docked: false, position: fit({ left: from.left + dx, top: from.top + dy }) });
  };

  const style: CSSProperties | undefined = position
    ? { left: position.left, top: position.top, bottom: "auto" }
    : undefined;

  const soundboardButton = callSoundboard?.allowed ? (
    <SoundboardPopover
      serverId={callSoundboard.serverId}
      align="start"
      trigger={
        <CallButton label="Soundboard" disabled={!canUseCallSoundboard(callSoundboard, isConnected)}>
          <Music2 size={15} />
        </CallButton>
      }
    />
  ) : (
    <CallButton
      label="Soundboard"
      disabled
      tooltip={
        callSoundboard
          ? "You can't use the soundboard in this channel"
          : "The soundboard is only in server voice channels"
      }>
      <Music2 size={15} />
    </CallButton>
  );

  return (
    <>
      <ContextMenu onOpenChange={setAudioMenuOpen}>
        <ContextMenuTrigger asChild>
          <div
            ref={ref}
            className="modern-call-bar"
            data-layout="fusion"
            data-floating-call-bar
            data-call-docked={!floating}
            data-dragging={dragging ? true : undefined}
            data-dock-hover={anchor.hover || undefined}
            style={style}
            role="region"
            aria-label="Persistent call controls"
            onContextMenuCapture={(event) => {
              // By where the pointer is as well as what was hit: a microphone that
              // is disabled while the call connects takes no events of its own.
              const bounds = microphoneRef.current?.getBoundingClientRect();
              setMenuOnMicrophone(
                !!microphoneRef.current?.contains(event.target as Node) ||
                  (!!bounds &&
                    event.clientX >= bounds.left &&
                    event.clientX <= bounds.right &&
                    event.clientY >= bounds.top &&
                    event.clientY <= bounds.bottom),
              );
            }}>
            <div className="modern-call-media" role="group" aria-label="Media">
              <CallButton
                label={isCameraEnabled ? "Turn camera off" : "Turn camera on"}
                // The camera pipeline requests focus after publication succeeds.
                onClick={() => void toggleCamera()}
                disabled={!isConnected}
                aria-pressed={isCameraEnabled}>
                {isCameraEnabled ? <Video size={15} /> : <VideoOff size={15} />}
              </CallButton>
              {soundboardButton}
              <ScreenShareSettingsPopover
                isSharing={isScreenSharing}
                onStarted={focusCall}
                align="start"
                trigger={
                  <CallButton label={isScreenSharing ? "Stream settings" : "Share screen"} disabled={!isConnected}>
                    {isScreenSharing ? <MonitorCog size={15} /> : <MonitorUp size={15} />}
                  </CallButton>
                }
              />
              {connectedChannelId != null && isConnected ? (
                <ActivityLauncher
                  channelId={connectedChannelId}
                  onStarted={focusCall}
                  trigger={
                    <CallButton label="Activities">
                      <Gamepad2 size={15} />
                    </CallButton>
                  }
                />
              ) : (
                <CallButton label="Activities" disabled>
                  <Gamepad2 size={15} />
                </CallButton>
              )}
              {/* a full-width row of its own, so the grid above stays even */}
              {isScreenSharing && (
                <ScreenShareContextMenu>
                  <CallButton
                    label="End stream"
                    className="modern-call-end-stream"
                    onClick={() => void stopScreenShare()}>
                    <MonitorX size={15} />
                  </CallButton>
                </ScreenShareContextMenu>
              )}
            </div>
            <div className="modern-call-primary" role="group" aria-label="Call">
              <CallButton
                ref={microphoneRef}
                label={isMicrophoneEnabled ? "Mute microphone" : "Unmute microphone"}
                tooltip={heldMute ? "Muted while you hold your push to mute key" : undefined}
                onClick={() => void toggleMicrophone()}
                disabled={!isConnected}
                aria-pressed={!isMicrophoneEnabled}
                data-held-mute={heldMute ? "" : undefined}>
                {isMicrophoneEnabled && !heldMute ? <Mic size={15} /> : <MicOff size={15} />}
              </CallButton>
              <CallButton label={isDeafened ? "Undeafen" : "Deafen"} onClick={toggleDeafen} aria-pressed={isDeafened}>
                {isDeafened ? <HeadphoneOff size={15} /> : <Headphones size={15} />}
              </CallButton>
              <CallButton label="Disconnect" tooltip="Leave call" className="modern-call-disconnect" onClick={leaveRTC}>
                <PhoneOff size={15} />
              </CallButton>
            </div>
            {/* the title at the bottom of the stack: what the call is, and the handle the panel moves by */}
            <div className="modern-call-title">
              {!placement.locked && (
                <button
                  type="button"
                  className="modern-call-grip"
                  aria-label="Move call panel"
                  aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home"
                  title={
                    placement.docked
                      ? "Drag to float the call panel anywhere"
                      : "Drag back to the corner, or double-click, to dock it again"
                  }
                  onPointerDown={onGripPointerDown}
                  onDoubleClick={dock}
                  onBlur={() => (keyboardOrigin.current = null)}
                  onKeyDown={(event) => {
                    const step = event.shiftKey ? 40 : 10;
                    const moves: Record<string, [number, number]> = {
                      ArrowLeft: [-step, 0],
                      ArrowRight: [step, 0],
                      ArrowUp: [0, -step],
                      ArrowDown: [0, step],
                    };
                    if (moves[event.key]) {
                      event.preventDefault();
                      moveBy(...moves[event.key]);
                    } else if (event.key === "Home") {
                      event.preventDefault();
                      dock();
                    } else if (event.key === "Escape" && keyboardOrigin.current) {
                      event.preventDefault();
                      update(keyboardOrigin.current);
                      keyboardOrigin.current = null;
                    }
                  }}>
                  <GripVertical size={18} aria-hidden />
                </button>
              )}
              <button
                type="button"
                className="modern-call-summary"
                onClick={() => void openConversation(connectedChannelId!)}
                aria-label={`Return to ${title}`}
                title={`Return to ${title}`}>
                <span className="modern-call-text">
                  <strong>{title}</strong>
                  {avatars.length > 0 && (
                    <span className="modern-call-peers">
                      {avatars.map((peer) => (
                        <span key={peer.key} className="modern-call-peer" title={peer.name}>
                          <UserAvatar
                            userId={peer.userId}
                            name={peer.name}
                            speaking={peer.speaking}
                            size="sm"
                            className="size-5 shrink-0"
                            avatarClassName="h-5 w-5"
                            fallbackClassName="text-[8px]"
                          />
                        </span>
                      ))}
                    </span>
                  )}
                </span>
              </button>
              {(status || quality) && (
                <CallStatsPopover
                  serverId={callServerId}
                  trigger={
                    <button
                      type="button"
                      className="modern-call-stats"
                      aria-label="Connection status"
                      title="Connection status">
                      {/* in the ping's place until there is one, so connecting doesn't resize the panel */}
                      {status && <span className="modern-call-status">{status}</span>}
                      {quality && (
                        <span className="modern-call-ping" data-quality={quality}>
                          <PingIcon size={13} aria-hidden="true" />
                          {ping} ms
                        </span>
                      )}
                    </button>
                  }
                />
              )}
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-64">
          {audioMenuOpen && (
            <>
              <CallAudioMenuItems inputMode={menuOnMicrophone} />
              <ContextMenuSeparator />
              <ContextMenuSub>
                <ContextMenuSubTrigger className="cursor-pointer">
                  <PanelBottom size={16} />
                  Call panel
                </ContextMenuSubTrigger>
                <ContextMenuSubContent className="w-56">
                  <ContextMenuItem
                    className="cursor-pointer"
                    onSelect={() => update({ ...current.current, locked: !current.current.locked })}>
                    {placement.locked ? <LockOpen size={16} /> : <Lock size={16} />}
                    {placement.locked ? "Unlock" : "Lock where it is"}
                  </ContextMenuItem>
                  {!placement.docked && (
                    <ContextMenuItem className="cursor-pointer" onSelect={dock}>
                      <CornerDownLeft size={16} />
                      Dock in the corner
                    </ContextMenuItem>
                  )}
                </ContextMenuSubContent>
              </ContextMenuSub>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
      {/* where it docks: always there to measure against, and shown while it is being dragged */}
      <span
        ref={slotRef}
        className="modern-call-slot"
        data-call-slot
        data-active={dragging?.docking || undefined}
        data-visible={dragging ? true : undefined}
        style={{ height: ref.current?.offsetHeight }}
        aria-hidden="true"
      />
    </>
  );
}
