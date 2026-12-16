import {
  Hash,
  Users,
  Search,
  User,
  Phone,
  PhoneOff,
  Volume2,
  Minimize2,
  Maximize2,
  UserPlus,
  LogOut,
} from "lucide-react";
import { useState, useRef, useEffect, useMemo, useCallback, useSyncExternalStore } from "react";
import { CallHostPicker, type CallHost } from "./CallHostPicker";
import { toast } from "sonner";

import { AddPeopleDialog } from "./AddPeopleDialog";
import { ChannelHeader, type ChannelHeaderAlongside } from "./ChannelHeader";
import { LeavePrivateChannelDialog, privateChannelLeaveLabel } from "./LeavePrivateChannelDialog";
import { SearchSidebar } from "./SearchSidebar";
import { LoadFailureView } from "./LoadFailureView";
import { UserProfileDialog } from "./UserProfileDialog";
import { PinnedMessagesMenu } from "./PinnedMessagesMenu";
import { MemberSidebar } from "./MemberSidebar";
import { UserProfileSidebar } from "./UserProfileSidebar";
import { useShell } from "./shell/ShellContext";
import { TextChannelContent } from "./TextChannelContent";
import { ChannelCall } from "./stage/ChannelCall";

import { useChannelActions, useChannelMessages } from "../hooks/useMessages";
import { useInstanceConfig } from "../hooks/useInstanceConfig";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useLivekit } from "../contexts/LivekitContext";
import { appAudio } from "../lib/audio";
import { showConversationOnScreen } from "../lib/notifications";
import { callContentFocus } from "../lib/callContentFocus";
import {
  describeBuzzCooldown,
  expandFormattingCommand,
  parseComposerInput,
  type ParsedComposerInput,
} from "../lib/slashCommands";

import { ChannelType, api, toApiErrorResponse } from "@refract-chat/sdk";
import type { IChannelType, IUserFull, IPollInput } from "@refract-chat/sdk";
import { useConversations } from "../hooks/useConversations";
import { useCurrentChannel } from "../hooks/useSelection";
import { usePermissions } from "../hooks/usePermissions";
import { useReadState } from "../hooks/useUnread";
import { unreadActions } from "../lib/unreadActions";
import { reportFailure } from "../lib/reportFailure";

interface ChannelViewProps {
  channelId: number;
  channelName: string;
  channelType: IChannelType;
  showMembers: boolean;
  onToggleMembers: () => void;
  /** set on the second pane of a split view: its header names the server and closes the pane */
  alongside?: ChannelHeaderAlongside;
}

export function ChannelView({
  channelName,
  channelId,
  channelType = ChannelType.SERVER_TEXT,
  showMembers,
  onToggleMembers,
  alongside,
}: ChannelViewProps) {
  const { goBack, isPrimaryPane = true } = useShell();
  const isPrivate = channelType === ChannelType.PRIVATE;
  const isVoice = channelType === ChannelType.SERVER_VOICE;
  // What is being written in each conversation this view has shown. One view
  // serves every conversation its pane opens, so a single text for all of
  // them followed its writer into the next one, a draft handed back by a
  // failed send included. Each conversation keeps its own, there on coming back.
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const messageInput = drafts[channelId] ?? "";
  const setDraft = useCallback((id: number, next: string | ((current: string) => string)) => {
    setDrafts((all) => {
      const current = all[id] ?? "";
      const text = typeof next === "function" ? next(current) : next;
      if (text === current) return all;
      if (text) return { ...all, [id]: text };
      const { [id]: _emptied, ...rest } = all;
      return rest;
    });
  }, []);
  const setMessageInput = useCallback((text: string) => setDraft(channelId, text), [channelId, setDraft]);
  const [userProfileDialogOpen, setUserProfileDialogOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [isCallExpanded, setIsCallExpanded] = useState(true);
  const [callHeaderActions, setCallHeaderActions] = useState<HTMLDivElement | null>(null);
  const [isSearchSidebarOpen, setIsSearchSidebarOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [addingPeople, setAddingPeople] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  // the instance chosen to host a new call in this conversation; null is this one
  const [callHostChoice, setCallHostChoice] = useState<{ channelId?: number; host: CallHost }>({ host: null });
  const callHost = callHostChoice.channelId === channelId ? callHostChoice.host : null;

  const { isConnected, connectedChannelId, startCallRTC, leaveRTC, outgoingCallChannelId, requestedStream } =
    useLivekit();
  const contentRequest = useSyncExternalStore(callContentFocus.subscribe, callContentFocus.get);

  // messages arriving here are already in front of the user: no popup or sound
  // for them (lib/notifications), split view's second pane included
  useEffect(() => showConversationOnScreen(channelId), [channelId]);

  useEffect(() => {
    if (isPrimaryPane && requestedStream?.channelId === channelId) setIsCallExpanded(true);
  }, [requestedStream, channelId, isPrimaryPane]);
  useEffect(() => {
    if (isPrimaryPane && contentRequest?.channelId === channelId && connectedChannelId === channelId)
      setIsCallExpanded(true);
  }, [contentRequest, channelId, connectedChannelId, isPrimaryPane]);

  const handleVoiceCall = () => {
    if (!channelId) return;

    if (isConnected && connectedChannelId === channelId) {
      leaveRTC();
    } else {
      void startCallRTC(channelId, callHost ?? undefined);
    }
  };

  // this channel's messages (lib/stores/messageStore), and what people do to them
  const {
    items: messages,
    initialScrollTargetMessageId,
    pendingJumpMessageId,
    contextWindow: isMessageContextWindow,
    hasMoreNewer: hasMoreNewerMessages,
    error: loadError,
    accessDenied: loadErrorIsAccessDenied,
  } = useChannelMessages(channelId);
  const {
    sendMessage,
    createPoll,
    startTyping,
    stopTyping,
    clearPendingJumpMessageId,
    jumpToMessage,
    jumpToLatest,
    retryLoad,
  } = useChannelActions(channelId);
  // a refusal is not something retrying will fix
  const onRetryLoad = loadErrorIsAccessDenied ? undefined : retryLoad;
  // where this user read up to, and moving it as they read, for this pane's channel
  const currentChannelReadState = useReadState(channelId);
  const markMessageAsRead = useCallback(
    (messageId: number, createdAt: number) => unreadActions.markMessageAsRead(channelId, messageId, createdAt),
    [channelId],
  );
  const { hasChannelPermission } = usePermissions();
  const currentChannel = useCurrentChannel();
  const privateChannels = useConversations();
  const { buzzLimits } = useInstanceConfig();
  const currentUser = useCurrentUser();
  // the split view's pane shows a conversation other than the selected one
  const conversation = isPrivate ? privateChannels.find((channel) => channel.id === channelId) : undefined;

  const canSendMessages = channelId !== undefined ? hasChannelPermission("send_messages", channelId) : false;

  // slow mode: one message per so many seconds, unless you may manage messages here
  const slowModeSeconds =
    channelId !== undefined &&
    currentChannel?.id === channelId &&
    currentChannel.type === ChannelType.SERVER_TEXT &&
    !hasChannelPermission("manage_messages", channelId)
      ? (currentChannel.slowModeSeconds ?? 0)
      : 0;
  // when this user may next send, per channel; kept across switching channels
  const [slowModeReadyAt, setSlowModeReadyAt] = useState<Record<number, number>>({});
  const readyAt = channelId !== undefined ? slowModeReadyAt[channelId] : undefined;
  const startSlowMode = useCallback(
    (id: number, seconds: number) => setSlowModeReadyAt((prev) => ({ ...prev, [id]: Date.now() + seconds * 1000 })),
    [],
  );

  // a private conversation's own members; a server channel's sidebar loads who can view it
  const privateMembers = useMemo(() => {
    if (!isPrivate || !currentChannel?.members) return [];
    return currentChannel.members.map((member) => member.user).filter((user): user is IUserFull => !!user);
  }, [currentChannel, isPrivate]);

  // polls go in text channels and group chats, not one-to-one conversations
  const canCreatePolls =
    channelId !== undefined &&
    !isVoice &&
    (!isPrivate || privateMembers.length > 2) &&
    canSendMessages &&
    hasChannelPermission("create_polls", channelId);

  const targetUser = useMemo(() => {
    if (!isPrivate || privateMembers.length > 2) return null;
    if (privateMembers.length === 2) {
      return privateMembers.find((user) => user.id !== currentUser?.id) || privateMembers[0];
    }
    return privateMembers[0] || currentUser;
  }, [isPrivate, privateMembers, currentUser]);

  const isTypingRef = useRef(false);
  const lastTypingEmitRef = useRef(0);
  const typingActions = useRef({ startTyping, stopTyping });
  typingActions.current = { startTyping, stopTyping };
  const typingChannelRef = useRef(channelId);

  useEffect(() => {
    const { startTyping, stopTyping } = typingActions.current;
    // Opening a conversation that holds a draft is not typing in it. The one
    // left was told as its actions were dropped, below.
    if (typingChannelRef.current !== channelId) {
      typingChannelRef.current = channelId;
      isTypingRef.current = false;
      return;
    }
    const hasText = messageInput.trim().length > 0;

    if (!hasText || document.hidden) {
      if (isTypingRef.current) {
        stopTyping();
        isTypingRef.current = false;
      }
      return;
    }

    if (!isTypingRef.current) {
      startTyping();
      isTypingRef.current = true;
      lastTypingEmitRef.current = Date.now();
    } else {
      const now = Date.now();
      if (now - lastTypingEmitRef.current > 1200) {
        startTyping();
        lastTypingEmitRef.current = now;
      }
    }

    const timeoutId = setTimeout(() => {
      if (isTypingRef.current) {
        stopTyping();
        isTypingRef.current = false;
      }
    }, 1800);

    return () => clearTimeout(timeoutId);
  }, [messageInput, channelId]);

  useEffect(() => {
    const stop = () => {
      if (isTypingRef.current) typingActions.current.stopTyping();
      isTypingRef.current = false;
    };
    const hidden = () => {
      if (document.hidden) stop();
    };
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (isTypingRef.current) {
        stopTyping();
      }
    };
  }, [stopTyping]);

  const handleJumpToMessage = async (messageId: number) => {
    try {
      await jumpToMessage(messageId);
    } catch (error) {
      reportFailure(error, "Couldn't go to that message.");
    }
  };

  /**
   * Run a slash command in place of sending its text.
   *
   * Failures are reported as a toast rather than thrown: the composer has
   * already been cleared by the time this runs, so an unreported error would
   * look exactly like a command that silently did nothing.
   */
  const runSlashCommand = async (
    parsed: Extract<ParsedComposerInput, { kind: "command" }>,
    replyToMessageId?: number | null,
  ): Promise<boolean> => {
    const { command, args } = parsed;

    // the composer hides commands without this permission, but one can still
    // be typed out in full
    if (!hasChannelPermission("use_slash_commands", channelId)) {
      toast.error("Your roles don't allow slash commands in this channel.");
      return false;
    }

    if (command.name === "buzz") {
      if (!isPrivate) {
        toast.error("Buzz is only available in private chats.");
        return false;
      }
      try {
        await api.message.buzz(channelId);
        appAudio.play("danger", { interrupt: true });
        toast.success("Buzz sent");
        return true;
      } catch (error) {
        const { code, message } = toApiErrorResponse(error);
        if (code === "buzz_cooldown") {
          // the server says how long is left: "wait 23s before buzzing again"
          const wait = /wait (\d+)s/.exec(message ?? "")?.[1];
          toast.error(
            wait
              ? `You can buzz again in ${wait}s.`
              : `You can only buzz once ${describeBuzzCooldown(buzzLimits.cooldownSeconds)}.`,
          );
        } else if (code === "buzz_not_allowed") {
          // covers both "not a direct message" and "disabled on this instance",
          // which the server distinguishes and the client should not guess at
          toast.error(message || "Buzz isn't available here.");
        } else {
          console.error("failed to send buzz", error);
          toast.error("Couldn't send that buzz.");
        }
        return false;
      }
    }

    if (command.name === "urgent") {
      if (!args) {
        toast.error("Add a message after /! to send it as urgent.");
        return false;
      }

      try {
        await sendMessage(args, undefined, replyToMessageId, { urgent: true });
        return true;
      } catch (error) {
        const { code } = toApiErrorResponse(error);
        if (code === "insufficient_permissions") {
          toast.error("Your roles don't allow urgent messages in this channel.");
        } else {
          console.error("failed to send urgent message", error);
          toast.error("Couldn't send that message.");
        }
        return false;
      }
    }
    return false;
  };

  const handleSend = async (mediaIds?: number[], replyToMessageId?: number | null) => {
    // the conversation this was written in: its draft is the one cleared and, if the send fails, given back
    const sentIn = channelId;
    if (!canSendMessages) return false;
    // still cooling down: keep what was typed
    if (slowModeSeconds > 0 && readyAt !== undefined && readyAt > Date.now()) return false;

    const draft = messageInput.trim();
    // the composer expands `/spoiler` as it sends; this covers a draft that skipped it
    const content = expandFormattingCommand(draft) || draft;
    if (!content && (!mediaIds || mediaIds.length === 0)) return false;

    if (isTypingRef.current) {
      stopTyping();
      isTypingRef.current = false;
    }

    const parsed = parseComposerInput(content);

    // a formatting command with nothing to format: keep it for the user to finish
    if (parsed.kind === "command" && parsed.command.formatting) {
      toast.error(`Add a message after /${parsed.command.token}.`);
      return false;
    }

    // a command consumes the whole line, so it never also sends the text - but
    // any attachments the user had queued would be lost silently, so they keep
    // their normal path and the slash is treated as ordinary text
    //
    // The command stays in the composer until it has run. One that is refused
    // - a buzz still cooling down - is left exactly as it was, rather than
    // vanishing and coming back.
    if (parsed.kind === "command" && (!mediaIds || mediaIds.length === 0)) {
      const sent = await runSlashCommand(parsed, replyToMessageId);
      // whatever was typed while it ran is kept
      if (sent) setDraft(sentIn, (current) => (current.trim() === draft ? "" : current));
      return sent;
    }

    setDraft(sentIn, "");

    try {
      await sendMessage(content, mediaIds, replyToMessageId);
      if (sentIn !== undefined && slowModeSeconds > 0) startSlowMode(sentIn, slowModeSeconds);
      return true;
    } catch (err) {
      const { code, message } = toApiErrorResponse(err);
      // The text goes back to the conversation it was written in, whichever
      // one is open by now, unless something newer has been typed there.
      if (code === "slow_mode" && sentIn !== undefined) {
        // sent from another window, or the channel turned slow mode on meanwhile:
        // give the text back and wait as long as the server says
        const wait = Number(/wait (\d+)s/.exec(message ?? "")?.[1] ?? slowModeSeconds);
        startSlowMode(sentIn, wait);
        setDraft(sentIn, (current) => current || content);
        toast.error(`Slow mode is on. Wait ${wait}s before sending again.`);
        return false;
      }
      console.error("failed to send message", err);
      setDraft(sentIn, (current) => current || content);
      toast.error(message || "Couldn't send that message. Your draft is ready to retry.");
      return false;
    }
  };

  /** post a poll, holding to slow mode as a message would; true once posted */
  const handleCreatePoll = async (poll: IPollInput): Promise<boolean> => {
    if (slowModeSeconds > 0 && readyAt !== undefined && readyAt > Date.now()) {
      toast.error(`Slow mode is on. Wait ${Math.ceil((readyAt - Date.now()) / 1000)}s before sending again.`);
      return false;
    }

    const sentIn = channelId;
    try {
      await createPoll(poll);
      if (slowModeSeconds > 0) startSlowMode(sentIn, slowModeSeconds);
      return true;
    } catch (err) {
      const { code, message } = toApiErrorResponse(err);
      if (code === "slow_mode") {
        const wait = Number(/wait (\d+)s/.exec(message ?? "")?.[1] ?? slowModeSeconds);
        startSlowMode(sentIn, wait);
        toast.error(`Slow mode is on. Wait ${wait}s before sending again.`);
        return false;
      }
      console.error("failed to post poll", err);
      toast.error(message || "Couldn't post that poll. Try again.");
      return false;
    }
  };

  const openUserProfile = useCallback((userId: number) => {
    setSelectedUserId(userId);
    setUserProfileDialogOpen(true);
  }, []);

  const isMembersSidebarOpen = showMembers && !isSearchSidebarOpen;
  const isSearchAvailable = !isVoice;

  useEffect(() => {
    if (isSearchAvailable) return;
    if (isSearchSidebarOpen) {
      setIsSearchSidebarOpen(false);
      if (!showMembers) {
        onToggleMembers();
      }
    }
  }, [isSearchAvailable, isSearchSidebarOpen, showMembers, onToggleMembers]);

  const handleToggleMembersSidebar = () => {
    if (isSearchSidebarOpen) {
      setIsSearchSidebarOpen(false);
    }
    onToggleMembers();
  };

  const handleToggleSearchSidebar = () => {
    if (isSearchSidebarOpen) {
      setIsSearchSidebarOpen(false);
      return;
    }

    if (showMembers) {
      onToggleMembers();
    }

    setIsSearchSidebarOpen(true);
  };

  if (loadError) {
    return (
      <>
        {/* the header is the only way to close a second pane that failed to load */}
        {alongside && <ChannelHeader alongside={alongside} />}
        <LoadFailureView
          title={loadErrorIsAccessDenied ? "You don't have access to this channel" : "Couldn't load this channel"}
          description={loadError}
          onRetry={onRetryLoad}
          className="flex-1"
        />
      </>
    );
  }

  const ChannelIcon = targetUser ? User : isPrivate ? Users : isVoice ? Volume2 : Hash;
  // in a split pane `currentChannel` is that pane's channel; private channels have no topic
  const description = currentChannel?.id === channelId ? currentChannel.description?.trim() || null : null;
  const inThisCall = isConnected && connectedChannelId === channelId;
  const calling = outgoingCallChannelId === channelId;
  const canHangUp = inThisCall && !calling;
  const membersLabel = `${isMembersSidebarOpen ? "Hide" : "Show"} ${targetUser ? "profile" : "members"}`;

  return (
    <div
      data-beam-channel={isVoice ? "voice" : "text"}
      className="relative flex-1 min-w-0 flex bg-transparent overflow-hidden">
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <ChannelHeader
          icon={<ChannelIcon size={18} aria-hidden />}
          name={channelName}
          description={description}
          alongside={alongside}>
          {(isVoice || isPrivate) && (
            <div ref={setCallHeaderActions} data-call-header-actions className="flex items-center gap-1 empty:hidden" />
          )}
          {isPrivate && (
            <button
              type="button"
              className="shell-icon-button"
              data-in-call={canHangUp || undefined}
              data-calling={calling || undefined}
              onClick={handleVoiceCall}
              disabled={calling}
              aria-label={calling ? "Calling…" : canHangUp ? "Hang up" : "Start call"}
              title={calling ? "Calling…" : canHangUp ? "Hang up" : "Start call"}>
              {canHangUp ? <PhoneOff size={18} aria-hidden /> : <Phone size={18} aria-hidden />}
            </button>
          )}
          {isPrivate && channelId !== undefined && !inThisCall && !calling && (
            <CallHostPicker
              channelId={channelId}
              members={privateMembers}
              value={callHost}
              onChange={(host) => setCallHostChoice({ channelId, host })}
            />
          )}

          {conversation && !conversation.messagingRefusal && (
            <button
              type="button"
              className="shell-icon-button"
              onClick={() => setAddingPeople(true)}
              aria-label="Add people"
              title="Add people">
              <UserPlus size={18} aria-hidden />
            </button>
          )}

          {conversation && (
            <button
              type="button"
              className="shell-icon-button"
              onClick={() => setConfirmLeave(true)}
              aria-label={privateChannelLeaveLabel(conversation.members?.length)}
              title={privateChannelLeaveLabel(conversation.members?.length)}>
              <LogOut size={18} aria-hidden />
            </button>
          )}

          {isPrivate && inThisCall && (
            <button
              type="button"
              className="shell-icon-button"
              onClick={() => setIsCallExpanded((prev) => !prev)}
              aria-label={isCallExpanded ? "Collapse call view" : "Expand call view"}
              title={isCallExpanded ? "Collapse call view" : "Expand call view"}>
              {isCallExpanded ? <Minimize2 size={18} aria-hidden /> : <Maximize2 size={18} aria-hidden />}
            </button>
          )}

          {!isVoice && <PinnedMessagesMenu onJumpToMessage={handleJumpToMessage} />}

          <button
            type="button"
            className="shell-icon-button"
            aria-label={membersLabel}
            aria-expanded={isMembersSidebarOpen}
            onClick={handleToggleMembersSidebar}
            title={membersLabel}>
            {targetUser ? <User size={18} aria-hidden /> : <Users size={18} aria-hidden />}
          </button>

          {isSearchAvailable && (
            <button
              type="button"
              className="shell-icon-button"
              aria-label="Search"
              aria-expanded={isSearchSidebarOpen}
              onClick={handleToggleSearchSidebar}
              title="Search">
              <Search size={18} aria-hidden />
            </button>
          )}
        </ChannelHeader>

        <div className="flex-1 min-w-0 flex overflow-hidden">
          <div className="flex-1 flex flex-col min-w-0">
            {/* every channel's call is the same; a conversation shows it above its messages */}
            {isVoice ? (
              <ChannelCall channelName={channelName} channelId={channelId} headerActions={callHeaderActions} />
            ) : (
              <>
                {isPrivate && connectedChannelId === channelId && (
                  <div
                    className={`flex shrink-0 flex-col border-b border-white/10 bg-white/5 p-2 transition-all duration-300 ${
                      isCallExpanded ? "h-[46vh] min-h-[320px] lg:h-[54vh]" : "h-44 md:h-56"
                    }`}>
                    <ChannelCall
                      channelName={channelName}
                      channelId={channelId}
                      compact={!isCallExpanded}
                      headerActions={callHeaderActions}
                    />
                  </div>
                )}
                <TextChannelContent
                  channelName={channelName}
                  channelId={channelId}
                  isPrivate={isPrivate}
                  messages={messages}
                  isPrimaryPane={isPrimaryPane}
                  messageInput={messageInput}
                  setMessageInput={setMessageInput}
                  onSend={handleSend}
                  onCreatePoll={canCreatePolls ? handleCreatePoll : undefined}
                  slowMode={slowModeSeconds > 0 ? { seconds: slowModeSeconds, readyAt: readyAt ?? null } : null}
                  onOpenUserProfile={openUserProfile}
                  lastReadAt={currentChannelReadState?.lastReadAt ?? null}
                  unreadCount={currentChannelReadState?.unreadCount ?? 0}
                  initialScrollMessageId={initialScrollTargetMessageId}
                  jumpToMessageId={pendingJumpMessageId}
                  onJumpMessageHandled={clearPendingJumpMessageId}
                  forceShowJumpToLatest={isMessageContextWindow && hasMoreNewerMessages}
                  onJumpToLatest={jumpToLatest}
                  onReadCandidate={markMessageAsRead}
                />
              </>
            )}
          </div>
        </div>
      </div>

      {isPrivate && targetUser ? (
        <UserProfileSidebar
          userId={targetUser.id}
          open={isMembersSidebarOpen}
          onClose={() => {
            if (!goBack()) handleToggleMembersSidebar();
          }}
          onOpenProfile={openUserProfile}
        />
      ) : (
        <MemberSidebar
          open={isMembersSidebarOpen}
          isVoice={isVoice}
          channelId={channelId}
          members={isPrivate ? privateMembers : undefined}
          serverId={isPrivate ? null : currentChannel?.serverId}
        />
      )}
      <SearchSidebar
        open={isSearchAvailable && isSearchSidebarOpen}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        onClose={() => setIsSearchSidebarOpen(false)}
        channelId={channelId}
        onJumpToMessage={handleJumpToMessage}
      />

      {conversation && (
        <>
          <AddPeopleDialog channel={conversation} open={addingPeople} onOpenChange={setAddingPeople} />
          <LeavePrivateChannelDialog
            channel={conversation}
            name={channelName}
            open={confirmLeave}
            onOpenChange={setConfirmLeave}
          />
        </>
      )}

      <UserProfileDialog
        open={userProfileDialogOpen}
        onOpenChange={setUserProfileDialogOpen}
        userId={selectedUserId}
        serverId={currentChannel?.serverId ?? null}
      />
    </div>
  );
}
