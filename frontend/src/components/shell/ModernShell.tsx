import { ChannelType } from "@refract-chat/sdk";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Columns2, PanelLeftOpen, Search, Shield } from "lucide-react";
import { toast } from "sonner";
import type { IChannel } from "@refract-chat/sdk";
import { useAuth } from "../../contexts/AuthContext";
import { useIsChannelLoading } from "../../hooks/useMessages";
import { messageActions } from "../../lib/messageActions";
import { messageLinks } from "../../lib/messageLinks";
import { useOpenChannelNsfwGate } from "../../hooks/useNsfwGate";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { usePendingApprovals } from "../../hooks/useInstanceConfig";
import { useTheme } from "../../contexts/ThemeContext";
import { useLivekit } from "../../contexts/LivekitContext";
import { useOpenConversation } from "../../hooks/useOpenConversation";
import { usePageTitle } from "../../hooks/usePageTitle";
import { useServers } from "../../hooks/useServers";
import {
  OPEN_CONVERSATION_EVENT,
  CONVERSATION_DRAG_TYPE,
  decodeConversationDrag,
  clampSplitRatio,
  setSplitHandler,
  stepShellHistory,
  visitShellLocation,
  type ShellHistory,
  type ShellPage,
} from "../../lib/shell";
import { getPrivateChannelDisplayName } from "../../lib/channelNames";
import { callContentFocus } from "../../lib/callContentFocus";
import { callDrop, type CallDrag, type CallDropZone } from "../../lib/callDrop";
import { ShellContext, type ShellContextValue } from "./ShellContext";
import { ShellNavigation, InboxButton } from "./ShellNavigation";
import { ChannelLists } from "./ChannelLists";
import { ShellServers, ShellInbox } from "./ShellPages";
import { FriendsHome } from "./FriendsHome";
import { ConversationSidebar } from "./ConversationSidebar";
import { FloatingCallBar } from "./FloatingCallBar";
import { FusionDockDividers } from "./FusionDockDividers";
import { CommandLauncher } from "./CommandLauncher";
import { SplitConversation } from "./SplitConversation";
import { CallDropTarget } from "./CallDropTarget";
import { UnreadBadge } from "../UnreadBadge";
import { ShellProfileMenu } from "./ShellProfileMenu";
import { TopBarServers } from "./TopBarServers";
import { channelStore } from "../../lib/stores/channelStore";
import { useConversationIds } from "../../hooks/useConversations";
import { useStableActions } from "../../hooks/useStableActions";
import { conversationStore } from "../../lib/stores/conversationStore";
import { conversationActions } from "../../lib/conversationActions";
import { useCurrentChannel, useSelectedChannelId, useSelectedServerId } from "../../hooks/useSelection";
import { selectionStore } from "../../lib/stores/selectionStore";
import { useUnreadTotals } from "../../hooks/useUnread";
import { CalendarView } from "../calendar/CalendarView";
import { OPEN_CALENDAR_EVENT, type CalendarDestination } from "../../lib/calendarNavigation";
import "./shell.css";
import "./fusion-sidebar.css";

interface ModernShellProps {
  voiceServerId: number | null;
  openSettings: () => void;
  openInstanceManage: () => void;
  createServer: () => void;
  joinServer: () => void;
  selectChannel: (id: number) => void;
  renderConversation: () => ReactNode;
  onSplitOpen?: () => void;
}

export default function ModernShell(props: ModernShellProps) {
  const { totalUnreadCount } = useUnreadTotals();
  const selectedServerId = useSelectedServerId();
  const selectedChannelId = useSelectedChannelId();
  const currentChannel = useCurrentChannel();
  const openChannelLoading = useIsChannelLoading(selectedChannelId);
  const servers = useServers();
  // which conversations there are: a message in one does not render the shell
  const conversationIds = useConversationIds();
  const currentUser = useCurrentUser();
  const { pendingApprovalCount } = usePendingApprovals();
  const { instanceRole } = useAuth();
  const { animationsEnabled } = useTheme();
  const { isConnected, connectedChannelId } = useLivekit();
  const contentRequest = useSyncExternalStore(callContentFocus.subscribe, callContentFocus.get);
  const openConversation = useOpenConversation();
  const [page, setPage] = useState<ShellPage>(() =>
    selectedChannelId !== null || selectedServerId !== null ? "conversation" : "home",
  );
  const [channelsOpen, setChannelsOpen] = useState(true);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [launcherMode, setLauncherMode] = useState<"navigate" | "split">("navigate");
  // the conversation beside the main one, and the server it is in (none for a direct message)
  const [split, setSplit] = useState<{ channelId: number; serverId: number | null; retainDuplicate?: boolean } | null>(
    null,
  );
  const [calendar, setCalendar] = useState<CalendarDestination | null>(null);
  const [secondaryCalendar, setSecondaryCalendar] = useState<CalendarDestination | null>(null);
  const activePane = useRef<"primary" | "secondary">("primary");
  const calendarNavigationVersion = useRef(0);
  const hasSplit = split !== null || secondaryCalendar !== null;
  const [mediaPrimaryChannelId, setMediaPrimaryChannelId] = useState<number | null>(null);
  const [requestedSplit, setRequestedSplit] = useState<{ id: number; known?: IChannel } | null>(null);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [dropActive, setDropActive] = useState(false);
  const [pendingMessage, setPendingMessage] = useState<{ channelId: number; messageId: number } | null>(null);
  const panes = useRef<HTMLDivElement>(null);
  const navigationVersion = useRef(0);
  const sidebarReopen = useRef<HTMLButtonElement>(null);
  const focusSidebarToggle = useRef(false);
  const toggleChannels = () => {
    focusSidebarToggle.current = true;
    setChannelsOpen((open) => !open);
  };
  useEffect(() => {
    if (!focusSidebarToggle.current) return;
    focusSidebarToggle.current = false;
    if (channelsOpen) document.querySelector<HTMLButtonElement>("#shell-channels [data-sidebar-collapse]")?.focus();
    else sidebarReopen.current?.focus();
  }, [channelsOpen]);

  const go = (next: ShellPage) => {
    setCalendar(null);
    setSecondaryCalendar(null);
    activePane.current = "primary";
    navigationVersion.current++;
    setPendingMessage(null);
    setPage(next);
    setSplit(null);
    setMediaPrimaryChannelId(null);
    selectionStore.selectChannel(null);
    selectionStore.selectServer(null);
    // on a phone the conversation list is a drawer over the stage, and the home is what was asked for
    if (next === "friends" && window.innerWidth <= 540) setChannelsOpen(false);
  };
  const openServer = (id: number) => {
    setCalendar(null);
    setSecondaryCalendar(null);
    activePane.current = "primary";
    navigationVersion.current++;
    setPendingMessage(null);
    setPage("conversation");
    setChannelsOpen(true);
    setSplit(null);
    setMediaPrimaryChannelId(null);
    if (selectedServerId !== id) selectionStore.selectChannel(null);
    selectionStore.selectServer(id);
  };
  const openChannel = (id: number, serverId?: number | null, preserveSplit = false) => {
    setCalendar(null);
    navigationVersion.current++;
    setPendingMessage(null);
    setPage("conversation");
    setMediaPrimaryChannelId(preserveSplit ? id : null);
    if (window.innerWidth <= 540) setChannelsOpen(false);
    const channel = conversationStore.get(id) ?? channelStore.channel(id);
    if (serverId !== undefined || channel) {
      const targetServer = serverId !== undefined ? serverId : channel!.serverId;
      selectionStore.selectServer(targetServer ?? null);
      props.selectChannel(id);
    } else {
      void openConversation(id);
    }
  };
  useEffect(() => {
    if (!contentRequest) return;
    if (!isConnected || contentRequest.channelId !== connectedChannelId) {
      callContentFocus.clear(contentRequest.requestId);
      return;
    }
    // The call's server is retained while another server/page is being browsed.
    const channel = conversationStore.get(contentRequest.channelId) ?? channelStore.channel(contentRequest.channelId);
    openChannel(contentRequest.channelId, channel ? (channel.serverId ?? null) : props.voiceServerId, true);
  }, [contentRequest?.requestId, connectedChannelId, isConnected]);
  const finishOpenSplit = (id: number, known?: IChannel) => {
    const channel = conversationStore.get(id) ?? channelStore.channel(id) ?? (known?.id === id ? known : undefined);
    if (!channel || channel.type === ChannelType.SERVER_VOICE) {
      toast.info("Choose a direct message or a text channel.");
      return;
    }
    if (page === "conversation" && selectedChannelId === id) {
      toast.info("That conversation is already open. Choose another chat to split.");
      return;
    }
    if (window.innerWidth <= 540) setChannelsOpen(false);
    props.onSplitOpen?.();
    setSecondaryCalendar(null);
    setSplit({ channelId: id, serverId: channel.serverId ?? null });
  };
  const openCalendar = (serverId: number, eventId?: number) => {
    const destination = { serverId, eventId, requestId: ++calendarNavigationVersion.current };
    if (activePane.current === "secondary" && hasSplit) {
      setSecondaryCalendar(destination);
      setSplit(null);
    } else {
      setCalendar(destination);
      setPage("conversation");
      selectionStore.selectServer(serverId);
      selectionStore.selectChannel(null);
    }
    if (window.innerWidth <= 540) setChannelsOpen(false);
  };
  const openCalendarRef = useRef(openCalendar);
  openCalendarRef.current = openCalendar;
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<CalendarDestination>).detail;
      if (detail && Number.isSafeInteger(detail.serverId)) openCalendarRef.current(detail.serverId, detail.eventId);
    };
    window.addEventListener(OPEN_CALENDAR_EVENT, open);
    return () => window.removeEventListener(OPEN_CALENDAR_EVENT, open);
  }, []);
  useEffect(() => {
    if (calendar && calendar.serverId !== selectedServerId) setCalendar(null);
    if (secondaryCalendar && !servers.some((server) => server.id === secondaryCalendar.serverId))
      setSecondaryCalendar(null);
  }, [calendar, secondaryCalendar, selectedServerId, servers]);
  // A newly-created DM reaches lib/stores/conversationStore in the same render as this request.
  const openSplit = (id: number, known?: IChannel) => setRequestedSplit({ id, known });
  useEffect(() => {
    if (requestedSplit === null) return;
    setRequestedSplit(null);
    finishOpenSplit(requestedSplit.id, requestedSplit.known);
  }, [requestedSplit]);
  useEffect(() => setSplitHandler((id, known) => openSplit(id, known)));
  // A call's floating window dropped on a conversation: the call takes the
  // main pane, showing what was dropped, and the conversation goes beside it.
  const openCallBeside = (zone: CallDropZone, drag: CallDrag) => {
    if (!isConnected || drag.channelId !== connectedChannelId || zone.channelId === drag.channelId) return false;
    const callChannel = conversationStore.get(drag.channelId) ?? channelStore.channel(drag.channelId);
    activePane.current = "primary";
    props.onSplitOpen?.();
    setSecondaryCalendar(null);
    setSplit({ channelId: zone.channelId, serverId: zone.serverId });
    openChannel(drag.channelId, callChannel ? (callChannel.serverId ?? null) : props.voiceServerId, true);
    if (drag.content) callContentFocus.request(drag.channelId, drag.content);
    return true;
  };
  useEffect(() => callDrop.setHandler(openCallBeside));

  // Existing friend actions, notifications and the stream player also navigate.
  useEffect(() => {
    navigationVersion.current++;
    if (selectedChannelId !== null || selectedServerId !== null) setPage("conversation");
  }, [selectedChannelId, selectedServerId]);
  const hasSelection = selectedChannelId !== null || selectedServerId !== null;
  // A conversation page with nothing in it - one still being looked up, or one
  // closed beneath the shell - shows the friends home rather than an empty pane.
  const shownPage: ShellPage = page === "conversation" && !hasSelection ? "friends" : page;
  // Leaving a group or losing a server drops the selection without going
  // anywhere: the friends home becomes the page, so history and the title agree.
  const hadSelection = useRef(hasSelection);
  useEffect(() => {
    const lost = hadSelection.current && !hasSelection;
    hadSelection.current = hasSelection;
    if (lost && page === "conversation") {
      setPage("friends");
      setSplit(null);
    }
  }, [hasSelection, page]);
  useEffect(() => {
    const opened = (event: Event) => {
      setCalendar(null);
      const detail = (event as CustomEvent<{ channelId?: number; preserveSplit?: boolean }>).detail;
      setMediaPrimaryChannelId(
        detail?.preserveSplit && Number.isSafeInteger(detail.channelId) ? detail.channelId! : null,
      );
      setPage("conversation");
      setPendingMessage(null);
    };
    window.addEventListener(OPEN_CONVERSATION_EVENT, opened);
    return () => window.removeEventListener(OPEN_CONVERSATION_EVENT, opened);
  }, []);
  // An 18+ channel's warning comes first: nothing of it is read, the message
  // jumped to included, until it is accepted, and then the jump goes ahead.
  const { blocked: openChannelWarned } = useOpenChannelNsfwGate(currentChannel);
  useEffect(() => {
    if (
      !pendingMessage ||
      selectedChannelId !== pendingMessage.channelId ||
      currentChannel?.id !== pendingMessage.channelId ||
      openChannelLoading ||
      openChannelWarned
    )
      return;
    setPendingMessage(null);
    void messageActions.jumpTo(pendingMessage.channelId, pendingMessage.messageId);
  }, [pendingMessage, selectedChannelId, currentChannel?.id, openChannelLoading, openChannelWarned]);
  // A server channel can stay beside anything, since the pane loads its own
  // server; it says so itself if the channel goes. A DM that goes, a server
  // left, or ordinary navigation to the same conversation closes it. Media
  // navigation may show the same call on the left while preserving the right.
  useEffect(() => {
    if (split === null) return;
    if (
      (split.channelId === selectedChannelId &&
        !split.retainDuplicate &&
        mediaPrimaryChannelId !== selectedChannelId) ||
      (split.serverId === null
        ? !conversationIds.includes(split.channelId)
        : !servers.some((s) => s.id === split.serverId))
    )
      setSplit(null);
  }, [split, selectedChannelId, mediaPrimaryChannelId, conversationIds, servers]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setLauncherMode("navigate");
        setLauncherOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);

  // The mouse's back and forward buttons move through the pages and
  // conversations visited. Whatever opened them - a click, a notification, the
  // launcher - counts, so the history follows what is on screen rather than
  // each way of getting there. Mid-change, a selection already means a conversation.
  const visited = useRef<ShellHistory>({ entries: [], index: -1 });
  useEffect(() => {
    if (!hasSelection && page === "conversation") return;
    visited.current = visitShellLocation(
      visited.current,
      hasSelection
        ? { page: "conversation", serverId: selectedServerId, channelId: selectedChannelId }
        : { page, serverId: null, channelId: null },
    );
  }, [hasSelection, page, selectedServerId, selectedChannelId]);
  const travel = (step: -1 | 1) => {
    const index = stepShellHistory(visited.current, step, (entry) =>
      entry.page !== "conversation"
        ? true
        : entry.serverId === null
          ? entry.channelId !== null && conversationIds.includes(entry.channelId)
          : servers.some((s) => s.id === entry.serverId),
    );
    if (index === null) return false;
    // moved first, so arriving there is not taken for somewhere new
    visited.current = { ...visited.current, index };
    const entry = visited.current.entries[index];
    if (entry.page !== "conversation") go(entry.page);
    else if (entry.channelId === null) openServer(entry.serverId!);
    else openChannel(entry.channelId, entry.serverId);
    return true;
  };
  const travelRef = useRef(travel);
  travelRef.current = travel;
  useEffect(() => {
    const sideButton = (event: MouseEvent) => event.button === 3 || event.button === 4;
    // a browser would otherwise leave the app for the page before it
    const down = (event: MouseEvent) => {
      if (sideButton(event)) event.preventDefault();
    };
    const up = (event: MouseEvent) => {
      // push to talk or push to mute on a side button, or one being bound, has it to itself
      if (!sideButton(event) || event.defaultPrevented) return;
      event.preventDefault();
      if ((event.target as Element | null)?.closest?.('[role="dialog"], [role="alertdialog"]')) return;
      travelRef.current(event.button === 3 ? -1 : 1);
    };
    window.addEventListener("mousedown", down);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("mouseup", up);
    };
  }, []);
  const resizeSplit = useCallback((clientX: number) => {
    const rect = panes.current?.getBoundingClientRect();
    if (rect) setSplitRatio(clampSplitRatio((clientX - rect.left) / rect.width, rect.width));
  }, []);
  // one identity for the shell's whole life, each running the latest version:
  // the context then changes only with what it shows, not with every render
  const shellActions = useStableActions({
    goHome: () => go("home"),
    goFriends: () => go("friends"),
    goBack: () => travel(-1),
    goInbox: () => go("inbox"),
    openServer: (id: number) => openServer(id),
    openCalendar: (serverId: number, eventId?: number) => openCalendar(serverId, eventId),
    openChannel: (id: number, serverId?: number | null) => openChannel(id, serverId),
    openSplit: (channelId: number, known?: IChannel) => openSplit(channelId, known),
    openMessage: (channelId: number, messageId: number, serverId: number | null) => {
      openChannel(channelId, serverId);
      setPendingMessage({ channelId, messageId });
    },
    openSettings: () => props.openSettings(),
    openInstanceManage: () => props.openInstanceManage(),
    createServer: () => props.createServer(),
    joinServer: () => props.joinServer(),
  });
  // a message link (lib/messageLinks) opens like any other jump to a message
  useEffect(
    () =>
      messageLinks.setOpener(({ channelId, messageId, serverId }) =>
        shellActions.openMessage(channelId, messageId, serverId),
      ),
    [shellActions],
  );
  const context = useMemo<ShellContextValue>(
    () => ({
      ...shellActions,
      page: shownPage,
      voiceServerId: props.voiceServerId,
      primaryChannelId: selectedChannelId,
      isPrimaryPane: true,
      calendarServerId: calendar?.serverId ?? secondaryCalendar?.serverId ?? null,
    }),
    [shellActions, shownPage, props.voiceServerId, selectedChannelId, calendar, secondaryCalendar],
  );
  const secondaryContext = useMemo<ShellContextValue>(() => ({ ...context, isPrimaryPane: false }), [context]);
  const isConversation = shownPage === "conversation";
  const splitServer = split?.serverId != null ? servers.find((s) => s.id === split.serverId) : undefined;
  const inServer = isConversation && selectedServerId !== null;
  // the friends home is the direct-message view with nothing open, so it keeps that sidebar
  const hasSidebar = isConversation || shownPage === "friends";
  const title = calendar
    ? "Events"
    : isConversation
      ? currentChannel?.type === ChannelType.PRIVATE
        ? getPrivateChannelDisplayName(currentChannel, currentUser?.id)
        : currentChannel?.name || "Conversation"
      : shownPage[0].toUpperCase() + shownPage.slice(1);
  usePageTitle(title, totalUnreadCount);

  return (
    <ShellContext.Provider value={context}>
      <div
        className="modern-shell"
        data-layout="fusion"
        data-animations={animationsEnabled}
        data-has-call={isConnected || connectedChannelId !== null}>
        <a
          href="#shell-main"
          className="shell-skip"
          onClick={(event) => {
            event.preventDefault();
            // focusable only while skipped to: a lasting tabindex would let a click on any blank
            // part of the conversation focus (and later ring) the whole area
            const main = document.getElementById("shell-main");
            if (!main) return;
            main.setAttribute("tabindex", "-1");
            main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
            main.focus();
          }}>
          Skip to content
        </a>
        <header className="shell-header">
          <button type="button" className="shell-wordmark" onClick={context.goHome} aria-label="Refract home">
            <img
              className="shell-brand-icon"
              src={`${import.meta.env.BASE_URL}brand/standard/icon-64.png`}
              alt=""
              width={28}
              height={28}
            />
          </button>
          <div data-fusion-dock-slot="left" className="shell-header-dock-slot" />
          <button
            type="button"
            className="shell-search"
            aria-label="Find a person, channel or server"
            onClick={() => {
              setLauncherMode("navigate");
              setLauncherOpen(true);
            }}>
            <Search size={16} />
            <span>Find a person, channel or server…</span>
            <kbd>Ctrl K</kbd>
          </button>
          <div data-fusion-dock-slot="right" className="shell-header-dock-slot" />
          <div className="shell-header-actions">
            <TopBarServers />
            <button
              type="button"
              className="shell-icon-button"
              aria-label="Split view"
              onClick={() => {
                setLauncherMode("split");
                setLauncherOpen(true);
              }}
              title="Choose a conversation, then open it in split view">
              <Columns2 size={17} />
            </button>
            {(instanceRole === "ADMIN" || instanceRole === "MOD") && (
              <button
                type="button"
                className="shell-icon-button relative"
                onClick={props.openInstanceManage}
                aria-label="Manage instance"
                title="Manage instance">
                <Shield size={18} />
                <UnreadBadge
                  count={pendingApprovalCount}
                  placement="corner"
                  label={`${pendingApprovalCount} pending account approvals`}
                />
              </button>
            )}
            <InboxButton />
            <ShellProfileMenu />
          </div>
        </header>
        <div className="shell-workspace">
          {hasSidebar && !channelsOpen && (
            <button
              ref={sidebarReopen}
              type="button"
              className="shell-sidebar-reopen"
              aria-expanded={false}
              aria-controls="shell-channels"
              aria-label="Expand channels"
              title="Show sidebar"
              onClick={toggleChannels}>
              <PanelLeftOpen size={18} />
            </button>
          )}
          {hasSidebar &&
            channelsOpen &&
            (inServer ? (
              <div id="shell-channels" className="shell-sidebar-slot">
                <ChannelLists onCollapse={toggleChannels} />
              </div>
            ) : (
              <div id="shell-channels" className="shell-sidebar-slot">
                <ConversationSidebar onCollapse={toggleChannels} />
              </div>
            ))}
          <main id="shell-main" className="shell-main">
            <div
              ref={panes}
              className="shell-panes"
              data-split={hasSplit}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes(CONVERSATION_DRAG_TYPE)) {
                  event.preventDefault();
                  setDropActive(true);
                }
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropActive(false);
              }}
              onDrop={async (event) => {
                const drag = decodeConversationDrag(event.dataTransfer.getData(CONVERSATION_DRAG_TYPE));
                setDropActive(false);
                if (!drag) return;
                event.preventDefault();
                const version = navigationVersion.current;
                try {
                  const id =
                    drag.kind === "channel"
                      ? drag.channelId
                      : await conversationActions.getOrCreatePrivateChannel([{ id: drag.userId, guid: drag.userGuid }]);
                  if (id && version === navigationVersion.current) openSplit(id);
                } catch {
                  toast.error("Could not open the conversation. Try again.");
                }
              }}>
              <section
                className="shell-conversation-pane"
                onPointerDownCapture={() => {
                  activePane.current = "primary";
                }}
                onFocusCapture={() => {
                  activePane.current = "primary";
                }}
                aria-label={isConversation ? "Main conversation" : "Main page"}
                style={hasSplit ? { flex: `0 0 ${splitRatio * 100}%` } : undefined}>
                {shownPage === "home" && <ShellServers />}
                {shownPage === "friends" && <FriendsHome />}
                {shownPage === "inbox" && <ShellInbox />}
                {isConversation &&
                  (calendar ? <CalendarView key={calendar.serverId} {...calendar} /> : props.renderConversation())}
                {isConversation && !calendar && currentChannel && currentChannel.type !== ChannelType.SERVER_VOICE && (
                  <CallDropTarget channelId={currentChannel.id} serverId={currentChannel.serverId ?? null} />
                )}
              </section>
              {hasSplit && (
                <>
                  <div
                    role="separator"
                    aria-label="Resize conversations"
                    aria-orientation="vertical"
                    aria-valuemin={20}
                    aria-valuemax={80}
                    aria-valuenow={Math.round(splitRatio * 100)}
                    tabIndex={0}
                    className="shell-split-resizer"
                    onPointerDown={(event) => {
                      event.currentTarget.setPointerCapture(event.pointerId);
                      resizeSplit(event.clientX);
                    }}
                    onPointerMove={(event) => {
                      if (event.currentTarget.hasPointerCapture(event.pointerId)) resizeSplit(event.clientX);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                      event.preventDefault();
                      setSplitRatio((ratio) =>
                        clampSplitRatio(
                          ratio + (event.key === "ArrowLeft" ? -0.05 : 0.05),
                          panes.current?.clientWidth ?? 1000,
                        ),
                      );
                    }}
                  />
                  <section
                    className="shell-conversation-pane shell-secondary-pane"
                    aria-label="Second conversation"
                    onPointerDownCapture={() => {
                      activePane.current = "secondary";
                    }}
                    onFocusCapture={() => {
                      activePane.current = "secondary";
                    }}>
                    <ShellContext.Provider value={secondaryContext}>
                      {secondaryCalendar ? (
                        <CalendarView
                          key={secondaryCalendar.serverId}
                          {...secondaryCalendar}
                          onOpenChannel={(channelId, serverId) => {
                            setSecondaryCalendar(null);
                            if (channelStore.channel(channelId)?.type === ChannelType.SERVER_VOICE) {
                              openChannel(channelId, serverId);
                            } else {
                              setSplit({ channelId, serverId, retainDuplicate: true });
                            }
                          }}
                          onClose={() => {
                            setSecondaryCalendar(null);
                            activePane.current = "primary";
                          }}
                        />
                      ) : (
                        split && (
                          <SplitConversation
                            key={split.channelId}
                            channelId={split.channelId}
                            serverId={split.serverId}
                            server={splitServer}
                            onClose={() => {
                              setSplit(null);
                              activePane.current = "primary";
                            }}
                          />
                        )
                      )}
                      {/* beside the call already, there is nothing for a drop to open */}
                      {split && !secondaryCalendar && !(isConversation && selectedChannelId === connectedChannelId) && (
                        <CallDropTarget channelId={split.channelId} serverId={split.serverId} />
                      )}
                    </ShellContext.Provider>
                  </section>
                </>
              )}
              {dropActive && <div className="shell-drop-target">Drop to open a conversation alongside this one</div>}
            </div>
          </main>
          {hasSidebar && <FusionDockDividers />}
        </div>
        <ShellNavigation />
        <FloatingCallBar />
        <CommandLauncher open={launcherOpen} onOpenChange={setLauncherOpen} mode={launcherMode} />
      </div>
    </ShellContext.Provider>
  );
}
