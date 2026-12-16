import { findLastMessageBefore } from "../lib/visibleMessages";
import { registerMessageViewport } from "../lib/messageWindow";
import { Fragment, useRef, useEffect, useLayoutEffect, useMemo, useState, useCallback } from "react";
import { Pin, Loader, ArrowDown, X, FileIcon, Upload, CornerUpLeft, Timer, UserPlus, CalendarDays } from "lucide-react";
import { toast } from "sonner";
import { UserMenu } from "./UserMenu";
import { BotBadge } from "./BotBadge";
import { MessageInput } from "./MessageInput";
import { MessageListSkeleton, RefractLoader } from "./LoadingStates";
import { TypingIndicator } from "./TypingIndicator";
import { useChannelActions, useChannelMessages } from "../hooks/useMessages";
import { useDisplayName } from "../hooks/useDisplayName";
import { useEmojiPacks } from "../hooks/useEmojiPacks";
import { useInstanceConfig } from "../hooks/useInstanceConfig";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useMemberTimeout } from "../hooks/useServers";
import { UserAvatar } from "./UserAvatar";
import { MessageContent } from "./MessageContent";
import { MessageAttachment } from "./MessageAttachment";
import { MessageReactions } from "./MessageReactions";
import { MessageActions } from "./MessageActions";
import { MessageMenu } from "./MessageMenu";
import { MessageReferencePreview } from "./MessageReferencePreview";
import { ServerInviteCard } from "./ServerInviteCard";
import { PollCard } from "./polls/PollCard";
import { CreatePollDialog } from "./polls/CreatePollDialog";
import { ClickToReveal } from "./ClickToReveal";
import { DeleteMessageDialog } from "./DeleteMessageDialog";
import { ForwardMessageDialog } from "./ForwardMessageDialog";
import { type MessageActionHandlers } from "./useMessageActions";

import {
  MediaType,
  IMessage,
  IMedia,
  IPollInput,
  toApiErrorResponse,
  describeSlowMode,
  formatCountdown,
  reactionKey,
  type IMessageReactionInput,
} from "@refract-chat/sdk";

import { uploadMediaFile } from "../lib/media";
import { serializeComposer, setComposerCaret } from "../lib/richComposer";
import { registerComposer } from "../lib/composerFocus";
import { useEmojiUsage, useQuickReactions } from "../hooks/useEmojiUsage";
import {
  dataTransferHasFiles,
  describeAttachmentRejection,
  filesFromDataTransfer,
  isPageDrag,
  markPageDrag,
  selectAttachableFiles,
  formatFileSizeLimit,
} from "../lib/attachments";
import { useMessagingRefusal } from "../hooks/useConversations";
import { useCurrentServer } from "../hooks/useSelection";
import { usePermissions } from "../hooks/usePermissions";
import { FederationDeliveryBadge } from "./FederationDeliveryBadge";
import { MessageRunSendStatus } from "./MessageSending";
import { QueuedMessageFailure } from "./QueuedMessageFailure";
import { reportFailure } from "../lib/reportFailure";
// import type { ChatMessage } from "../types/message";

// messages from the same author inside this window render as one group, matching discord
const HIDDEN_MESSAGE_LABELS: Record<string, string> = {
  ban: "Hidden: sent by someone since banned",
};

const MESSAGE_GROUP_WINDOW_MS = 7 * 60_000;
const TOP_LOAD_OFFSET_PX = 160;
const NEAR_BOTTOM_OFFSET_PX = 120;
// Scroll offsets snap to device pixels while scrollHeight and clientHeight are
// rounded, so at some zoom levels and display scales the very bottom measures a
// pixel or two short. Closer than this counts as the bottom.
const AT_BOTTOM_TOLERANCE_PX = 4;
const READ_MARKER_VIEWPORT_PADDING_PX = 24;
const READ_UPDATE_DEBOUNCE_MS = 250;
const MESSAGE_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

// timestamps reach us as epoch ms from the api, but socket payloads and cached
// entries can still carry iso strings or dates - normalise before comparing
function toEpochMs(value: unknown): number {
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  return Number.NaN;
}

function isSameCalendarDay(a: number, b: number): boolean {
  const dateA = new Date(a);
  const dateB = new Date(b);
  return (
    dateA.getFullYear() === dateB.getFullYear() &&
    dateA.getMonth() === dateB.getMonth() &&
    dateA.getDate() === dateB.getDate()
  );
}

function formatMessageTime(createdAtMs: number): string {
  if (!Number.isFinite(createdAtMs)) return "";
  return MESSAGE_TIME_FORMATTER.format(createdAtMs);
}

function formatMessageDay(createdAtMs: number, today: number): string {
  if (isSameCalendarDay(createdAtMs, today)) return "Today";
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameCalendarDay(createdAtMs, yesterday.getTime())) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, {
    month: "long",
    day: "numeric",
    ...(new Date(createdAtMs).getFullYear() !== new Date(today).getFullYear() ? { year: "numeric" } : {}),
  }).format(createdAtMs);
}

function distanceFromBottom(container: HTMLElement): number {
  return container.scrollHeight - container.scrollTop - container.clientHeight;
}

/**
 * Put a message in the middle of the list, moving the list alone. `scrollIntoView`
 * also scrolls the boxes around it, even those that hide their overflow: a message
 * too near the end to be centred took the composer up the window with it.
 */
function centreInList(container: HTMLElement, row: HTMLElement) {
  const list = container.getBoundingClientRect();
  const target = row.getBoundingClientRect();
  container.scrollTop += target.top + target.height / 2 - (list.top + list.height / 2);
}

type MessageRow = {
  message: IMessage;
  createdAtMs: number;
  // first message of a run: renders the avatar, author name and timestamp
  startsGroup: boolean;
  // last message of a run: used for the spacing below the group
  endsGroup: boolean;
  // the run it belongs to, its first message first: one list shared by its rows, as the header speaks for them all
  run: IMessage[];
  showUnreadDivider: boolean;
};

function continuesGroup(previous: MessageRow, current: MessageRow): boolean {
  if (previous.message.systemType || current.message.systemType) return false;
  if (previous.message.createdBy === null || current.message.createdBy === null) return false;
  if (previous.message.createdBy !== current.message.createdBy) return false;
  if (!Number.isFinite(previous.createdAtMs) || !Number.isFinite(current.createdAtMs)) return false;

  const delta = current.createdAtMs - previous.createdAtMs;
  if (delta < 0 || delta > MESSAGE_GROUP_WINDOW_MS) return false;

  // a group never spans midnight, so the day is always readable from its header
  return isSameCalendarDay(previous.createdAtMs, current.createdAtMs);
}

interface PendingAttachment {
  id: string; // local temp id
  file: File;
  previewUrl: string; // local preview URL
  uploading: boolean;
  mediaId?: number; // set once upload completes
  error?: boolean;
}

interface TextChannelContentProps {
  channelName: string;
  channelId?: number;
  isPrivate: boolean;
  messages: IMessage[];
  isPrimaryPane?: boolean;
  messageInput: string;
  setMessageInput: (val: string) => void;
  onSend: (mediaIds?: number[], replyToMessageId?: number | null) => void | boolean | Promise<void | boolean>;
  // set where this user may post a poll here; true once it is posted
  onCreatePoll?: (poll: IPollInput) => Promise<boolean>;
  // set when slow mode applies to this user here; readyAt is when they may send next
  slowMode?: { seconds: number; readyAt: number | null } | null;
  onOpenUserProfile: (userId: number) => void;
  lastReadAt: string | null;
  unreadCount: number;
  initialScrollMessageId: number | null;
  jumpToMessageId: number | null;
  onJumpMessageHandled: () => void;
  forceShowJumpToLatest: boolean;
  onJumpToLatest: () => Promise<void>;
  onReadCandidate: (messageId: number, createdAt: number) => Promise<void>;
}

export function TextChannelContent({
  channelName,
  channelId,
  isPrivate,
  messages,
  isPrimaryPane = true,
  messageInput,
  setMessageInput,
  onSend,
  onCreatePoll,
  slowMode,
  onOpenUserProfile,
  lastReadAt,
  unreadCount,
  initialScrollMessageId,
  jumpToMessageId,
  onJumpMessageHandled,
  forceShowJumpToLatest,
  onJumpToLatest,
  onReadCandidate,
}: TextChannelContentProps) {
  // this channel's paging and load state (lib/stores/messageStore); the rows come in as `messages`
  const {
    pinnedIds: pinnedMessages,
    loadingOlder: isLoadingOlderMessages,
    hasMoreOlder: hasMoreOlderMessages,
    loadingNewer: isLoadingNewerMessages,
    hasMoreNewer: hasMoreNewerMessages,
    contextWindow: isContextWindow,
    loading: isLoadingChannelMessages,
  } = useChannelMessages(channelId);
  const {
    loadOlderMessages,
    loadNewerMessages,
    addReaction,
    toggleReaction,
    editMessage,
    deleteMessage,
    jumpToMessage,
  } = useChannelActions(channelId);
  const { hasChannelPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const getDisplayName = useDisplayName();
  const { customEmojiByName } = useEmojiPacks();
  const { uploadLimits } = useInstanceConfig();
  const currentUser = useCurrentUser();

  const serverIdForNames = isPrivate ? null : currentServer?.id;

  // a one-to-one conversation closed by a block, or because they aren't friends and
  // the other person's settings don't let them in. hasChannelPermission already
  // refuses sending here; this is only so the composer can say why
  const messagingRefusal = useMessagingRefusal(channelId);

  // likewise a timeout, which also refuses sending through hasChannelPermission
  const ownTimeout = useMemberTimeout(isPrivate ? null : currentServer?.id, currentUser?.id);
  const timedOutUntil = !isPrivate ? ownTimeout : null;

  const canSendMessages = channelId !== undefined ? hasChannelPermission("send_messages", channelId) : false;
  const canUploadFiles = channelId !== undefined ? hasChannelPermission("upload_files", channelId) : false;
  const canAddReactions = channelId !== undefined ? hasChannelPermission("add_reactions", channelId) : false;
  const canManageMessages = channelId !== undefined ? hasChannelPermission("manage_messages", channelId) : false;
  const [isPollDialogOpen, setIsPollDialogOpen] = useState(false);
  const [today, setToday] = useState(() => new Date().setHours(0, 0, 0, 0));
  useEffect(() => {
    const refreshDay = () => setToday(new Date().setHours(0, 0, 0, 0));
    const interval = window.setInterval(refreshDay, 30_000);
    window.addEventListener("focus", refreshDay);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshDay);
    };
  }, []);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesContentRef = useRef<HTMLDivElement>(null);
  // Pinned to the newest message: arrivals, images loading and the composer
  // resizing all keep it in view, until the user scrolls up.
  const isFollowingLatestRef = useRef(true);
  const viewportRef = useRef<ReturnType<typeof registerMessageViewport> | null>(null);
  useLayoutEffect(() => {
    if (channelId === undefined) return;
    const viewport = registerMessageViewport(channelId, isPrimaryPane ? "primary" : "secondary");
    viewportRef.current = viewport;
    viewport.setFollowing(isFollowingLatestRef.current);
    return () => {
      viewport.dispose();
      if (viewportRef.current === viewport) viewportRef.current = null;
    };
  }, [channelId, isPrimaryPane]);
  // Where the bottom was when last seen while following. Only the user scrolling
  // up takes the list below it; content growing underneath never moves it.
  const pinnedScrollTopRef = useRef(0);
  // Updated after explicit positioning as well as scrolling, so opening at a
  // read marker or restoring an anchor cannot request another history page.
  const historyScrollTopRef = useRef(0);
  // what the list ended with at the last commit, to tell messages arriving at the
  // bottom from older history loading above them
  const newestRowRef = useRef<{ channelId: number | null; messageId: number | null }>({
    channelId: null,
    messageId: null,
  });
  const prependAnchorRef = useRef<{
    scrollHeight: number;
    scrollTop: number;
    messageId?: string;
    offset?: number;
  } | null>(null);
  const initialScrollKeyRef = useRef<string | null>(null);
  const readDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastReadCandidateMessageIdRef = useRef<number | null>(null);
  const highlightTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightedMessageRef = useRef<HTMLElement | null>(null);

  const [replyTarget, setReplyTarget] = useState<IMessage | null>(null);
  const [pendingDelete, setPendingDelete] = useState<IMessage | null>(null);
  const [forwardTarget, setForwardTarget] = useState<IMessage | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const editInputRef = useRef<HTMLElement | null>(null);
  // the composer is a contenteditable div, not an input
  const composerRef = useRef<HTMLElement | null>(null);
  // further from the bottom than a glance, so a way back is offered
  const [isAwayFromLatest, setIsAwayFromLatest] = useState(false);
  const [newMessagesSinceDetach, setNewMessagesSinceDetach] = useState(0);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const pendingAttachmentsRef = useRef<PendingAttachment[]>([]);
  const dragDepthRef = useRef(0);
  const composerSessionRef = useRef({ channelId });
  if (composerSessionRef.current.channelId !== channelId) composerSessionRef.current = { channelId };

  useEffect(() => {
    pendingAttachmentsRef.current = pendingAttachments;
  }, [pendingAttachments]);

  useEffect(() => {
    return () => {
      pendingAttachmentsRef.current.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl));
    };
  }, []);

  const lastReadAtMs = useMemo(() => {
    if (!lastReadAt) return Number.NaN;
    return Date.parse(lastReadAt);
  }, [lastReadAt]);

  const firstUnreadIndex = useMemo(() => {
    if (unreadCount <= 0 || !Number.isFinite(lastReadAtMs)) {
      return -1;
    }

    return messages.findIndex((message) => toEpochMs(message.createdAt) > lastReadAtMs);
  }, [messages, unreadCount, lastReadAtMs]);

  const currentUserId = currentUser?.id;

  const removeMessage = useCallback(
    (message: IMessage) => {
      void deleteMessage(message.id).catch((error) => reportFailure(error, "Couldn't delete that message."));
    },
    [deleteMessage],
  );

  const requestDelete = useCallback(
    (message: IMessage, skipConfirm: boolean) => {
      // always ask, unless the delete was shift-clicked
      if (skipConfirm) {
        removeMessage(message);
        return;
      }

      setPendingDelete(message);
    },
    [removeMessage],
  );

  const beginEditing = useCallback((message: IMessage) => {
    setEditingMessageId(message.id);
    setEditDraft(message.content);
  }, []);

  const cancelEditing = useCallback(() => {
    setEditingMessageId(null);
    setEditDraft("");
    // hand focus back to the composer, otherwise escaping an edit leaves the
    // caret nowhere and the next keystroke goes to the page
    composerRef.current?.focus();
  }, []);

  const commitEdit = useCallback(async () => {
    if (editingMessageId === null) return;

    const draft = editDraft;
    const messageId = editingMessageId;

    // close first so the list settles even if the request is slow
    setEditingMessageId(null);
    setEditDraft("");
    composerRef.current?.focus();

    try {
      await editMessage(messageId, draft);
    } catch {
      // editMessage already rolled the content back
    }
  }, [editingMessageId, editDraft, editMessage]);

  // Use the pane's history loader as well as its scroll target, so replies to
  // older messages work even when the original is outside the loaded window.
  const jumpToReply = useCallback(
    async (messageId: number) => {
      try {
        await jumpToMessage(messageId);
      } catch {
        toast.error("Could not open the original message.");
      }
    },
    [jumpToMessage],
  );

  // one object so the action list is not rebuilt on every render
  const actionHandlers = useMemo<MessageActionHandlers>(
    () => ({
      onReply: (message) => {
        setReplyTarget(message);
        // Wait for the context menu to release focus before placing the caret.
        requestAnimationFrame(() => composerRef.current?.focus());
      },
      onForward: (message) => setForwardTarget(message),
      onEdit: (message) => beginEditing(message),
      onDelete: (message, skipConfirm) => requestDelete(message, skipConfirm),
      onOpenProfile: (userId) => onOpenUserProfile(userId),
    }),
    [beginEditing, requestDelete, onOpenUserProfile],
  );

  const editableOwnMessage = useMemo(() => {
    if (currentUserId === undefined) return null;

    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.createdBy !== currentUserId) continue;
      if (message.isPending || message.isFailed) continue;
      // a poll's text only stands in for its card, and cannot be edited
      if (message.poll) continue;
      return message;
    }

    return null;
  }, [messages, currentUserId]);

  const editMostRecentOwnMessage = useCallback(() => {
    if (!editableOwnMessage) return;
    beginEditing(editableOwnMessage);
  }, [editableOwnMessage, beginEditing]);

  // focus the editor once it is on screen
  useEffect(() => {
    if (editingMessageId === null) return;

    const input = editInputRef.current;
    if (!input) return;

    input.focus();
    setComposerCaret(input, editDraft.length);
  }, [editingMessageId]);

  // The friends list asks for the caret here when it opens a DM (lib/composerFocus),
  // after any draft already typed in this conversation.
  useEffect(() => {
    if (channelId === undefined) return;
    return registerComposer(channelId, () => {
      const input = composerRef.current;
      if (!input || input.getAttribute("contenteditable") === "false") return;
      input.focus();
      setComposerCaret(input, serializeComposer(input).length);
    });
  }, [channelId]);

  // Leaving the channel abandons its edit, reply and queued attachments.
  // In-flight sends are scoped to their original composer session.
  useEffect(() => {
    setEditingMessageId(null);
    setEditDraft("");
    setReplyTarget(null);
    pendingAttachmentsRef.current.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl));
    pendingAttachmentsRef.current = [];
    setPendingAttachments([]);
    setAttachmentError(null);
    setIsSending(false);
  }, [channelId]);

  // the channel whose messages are on screen, or none while the list is empty (still
  // loading, or nothing sent yet) - anything scroll related waits for it to be this one
  const renderedChannelId = messages.length > 0 ? messages[0].channelId : null;
  const initialScrollKey = `${channelId ?? "none"}:${initialScrollMessageId ?? "latest"}`;

  // resolve grouping up front so each row knows whether it opens or closes a run
  const messageRows = useMemo<MessageRow[]>(() => {
    const rows: MessageRow[] = messages.map((message, index) => ({
      message,
      createdAtMs: toEpochMs(message.createdAt),
      startsGroup: true,
      endsGroup: true,
      run: [],
      showUnreadDivider: index === firstUnreadIndex,
    }));

    rows.forEach((row, index) => {
      const previous = index > 0 ? rows[index - 1] : null;
      // the unread divider always breaks the run, so the first unread message
      // is never an author-less line dangling under the separator
      row.startsGroup = previous === null || row.showUnreadDivider || !continuesGroup(previous, row);
      if (previous && !row.startsGroup) row.run = previous.run;
      row.run.push(row.message);
    });

    rows.forEach((row, index) => {
      const next = index < rows.length - 1 ? rows[index + 1] : null;
      row.endsGroup = next === null || next.startsGroup;
    });

    return rows;
  }, [messages, firstUnreadIndex]);

  /** a hidden message shows collapsed until the reader chooses to see it */
  const hideable = useCallback(
    (message: IMessage, body: React.ReactNode) =>
      message.hiddenReason ? (
        <ClickToReveal label={HIDDEN_MESSAGE_LABELS[message.hiddenReason] ?? "Hidden message"} className="mt-0.5">
          {body}
        </ClickToReveal>
      ) : (
        body
      ),
    [],
  );

  // shared by the attach button, drag-and-drop and ctrl+v
  const handleFileSelect = useCallback(
    async (files: File[]) => {
      if (!canUploadFiles || files.length === 0) return;
      const uploadSession = composerSessionRef.current;

      const selection = selectAttachableFiles(files, pendingAttachmentsRef.current.length, uploadLimits);
      setAttachmentError(describeAttachmentRejection(selection));

      if (selection.accepted.length === 0) return;

      const newAttachments: PendingAttachment[] = selection.accepted.map((file) => ({
        id: `${Date.now()}-${Math.random()}`,
        file,
        previewUrl: URL.createObjectURL(file),
        uploading: true,
      }));

      // keep the ref in step immediately so a second drop in the same tick
      // still counts against the per-message cap
      pendingAttachmentsRef.current = [...pendingAttachmentsRef.current, ...newAttachments];
      setPendingAttachments((prev) => [...prev, ...newAttachments]);

      // upload each file and update state with resulting media id
      for (const attachment of newAttachments) {
        try {
          const res = await uploadMediaFile(MediaType.MESSAGE_ATTACHMENT, attachment.file, uploadLimits);
          if (composerSessionRef.current !== uploadSession) return;
          setPendingAttachments((prev) =>
            prev.map((a) => (a.id === attachment.id ? { ...a, uploading: false, mediaId: res.media.id } : a)),
          );
        } catch (error) {
          if (composerSessionRef.current !== uploadSession) return;
          setAttachmentError(toApiErrorResponse(error).message || "The attachment could not be uploaded. Try again.");
          setPendingAttachments((prev) =>
            prev.map((a) => (a.id === attachment.id ? { ...a, uploading: false, error: true } : a)),
          );
        }
      }
    },
    [canUploadFiles, uploadLimits],
  );

  const removeAttachment = (id: string) => {
    const attachment = pendingAttachmentsRef.current.find((a) => a.id === id);
    if (attachment) URL.revokeObjectURL(attachment.previewUrl);
    pendingAttachmentsRef.current = pendingAttachmentsRef.current.filter((a) => a.id !== id);
    setPendingAttachments(pendingAttachmentsRef.current);
  };

  // only files dragged in from outside - an image dragged off a message here
  // would just be uploaded again
  const isUploadDrag = (dataTransfer: DataTransfer) =>
    canUploadFiles && dataTransferHasFiles(dataTransfer) && !isPageDrag(dataTransfer);

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isUploadDrag(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isUploadDrag(e.dataTransfer)) return;
    // without this the browser refuses the drop
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = () => {
    // dragenter/dragleave also fire for every child, so count depth instead of
    // hiding the overlay on the first leave. no file check here - some browsers
    // withhold the drag types on leave, and the depth never went up for a
    // non-file drag anyway
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDraggingFiles(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isUploadDrag(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    void handleFileSelect(filesFromDataTransfer(e.dataTransfer));
  };

  // a file dropped outside the drop zone would otherwise navigate away from the app
  useEffect(() => {
    // bubbles up after any handler that clears the drag data to set its own
    const tagPageDrag = (event: DragEvent) => markPageDrag(event.dataTransfer);

    const blockNavigation = (event: DragEvent) => {
      if (!event.dataTransfer || !dataTransferHasFiles(event.dataTransfer)) return;
      event.preventDefault();
      // nowhere takes back an image dragged off the page, not even the composer,
      // which would otherwise paste it in as an <img>
      if (isPageDrag(event.dataTransfer)) event.dataTransfer.dropEffect = "none";
    };

    const resetDragState = () => {
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
    };

    window.addEventListener("dragstart", tagPageDrag);
    window.addEventListener("dragover", blockNavigation);
    window.addEventListener("drop", blockNavigation);
    window.addEventListener("drop", resetDragState);
    window.addEventListener("dragend", resetDragState);

    return () => {
      window.removeEventListener("dragstart", tagPageDrag);
      window.removeEventListener("dragover", blockNavigation);
      window.removeEventListener("drop", blockNavigation);
      window.removeEventListener("drop", resetDragState);
      window.removeEventListener("dragend", resetDragState);
    };
  }, []);

  // ctrl+v with the composer unfocused still attaches - the composer handles
  // its own paste, and pastes aimed at any other field are left alone
  useEffect(() => {
    if (!canUploadFiles) return;

    const handleWindowPaste = (event: ClipboardEvent) => {
      // something above the channel, such as a profile card, already took it
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }

      const files = filesFromDataTransfer(event.clipboardData);
      if (files.length === 0) return;

      event.preventDefault();
      void handleFileSelect(files);
    };

    window.addEventListener("paste", handleWindowPaste);
    return () => window.removeEventListener("paste", handleWindowPaste);
  }, [canUploadFiles, handleFileSelect]);

  const handleSendWithMedia = async () => {
    if (!canSendMessages || isSending || isCoolingDown || !canSubmitMessage || hasBlockingAttachments) {
      return;
    }

    const uploadedIds = pendingAttachments.filter((a) => a.mediaId !== undefined).map((a) => a.mediaId as number);
    const sentSession = composerSessionRef.current;
    const replyToMessageId = replyTarget?.id ?? null;
    setIsSending(true);
    try {
      // Sending returns the conversation to its newest message. Only a window of
      // older history has to load first; otherwise this is immediate, and the
      // message renders in the same commit as the composer clearing.
      const returning = returnToLatest();
      if (returning) {
        await returning.catch((error) => console.error("failed to load the latest messages before sending:", error));
        if (composerSessionRef.current !== sentSession) return;
      }
      // Keep the reply and attachment previews until the server accepts them.
      // Empty sends and slow-mode refusals must never silently cancel a reply.
      const sent = await onSend(uploadedIds.length > 0 ? uploadedIds : undefined, replyToMessageId);
      if (sent === false || composerSessionRef.current !== sentSession) return;
      const sentIds = new Set(pendingAttachments.map((attachment) => attachment.id));
      pendingAttachments.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl));
      pendingAttachmentsRef.current = pendingAttachmentsRef.current.filter((attachment) => !sentIds.has(attachment.id));
      setPendingAttachments(pendingAttachmentsRef.current);
      setAttachmentError(null);
      setReplyTarget((current) => (current?.id === replyToMessageId ? null : current));
    } catch {
      // The send handler reports failures; retain the reply and attachments for retry.
    } finally {
      if (composerSessionRef.current === sentSession) setIsSending(false);
    }
  };

  // seconds until slow mode lets this user send again, ticking down
  const slowModeReadyAt = slowMode?.readyAt ?? null;
  const [slowModeRemaining, setSlowModeRemaining] = useState(0);
  useEffect(() => {
    const tick = () => setSlowModeRemaining(slowModeReadyAt ? Math.max(0, (slowModeReadyAt - Date.now()) / 1000) : 0);
    tick();
    if (!slowModeReadyAt || slowModeReadyAt <= Date.now()) return;
    const timer = window.setInterval(() => {
      tick();
      if (slowModeReadyAt <= Date.now()) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [slowModeReadyAt]);
  const isCoolingDown = !!slowMode && slowModeRemaining > 0;

  const hasUploadedAttachments = pendingAttachments.some((a) => a.mediaId !== undefined);
  const hasBlockingAttachments = pendingAttachments.some((a) => a.uploading || a.error || a.mediaId === undefined);
  const canSubmitMessage = messageInput.trim().length > 0 || hasUploadedAttachments;

  const findLatestVisibleMessage = useCallback(
    (container: HTMLDivElement): { messageId: number; createdAt: number } | null => {
      const containerRect = container.getBoundingClientRect();
      const messageElements = container.querySelectorAll<HTMLElement>("[data-message-id]");

      const element = findLastMessageBefore(messageElements, containerRect.bottom - READ_MARKER_VIEWPORT_PADDING_PX);
      if (!element) return null;
      const messageId = Number(element.dataset.messageId);
      const createdAt = Number(element.dataset.messageCreatedAt);
      if (!Number.isFinite(messageId) || !Number.isFinite(createdAt) || messageId <= 0) return null;
      return { messageId, createdAt };
    },
    [],
  );

  const scheduleReadCandidate = useCallback(
    (container: HTMLDivElement) => {
      if (readDebounceRef.current) {
        clearTimeout(readDebounceRef.current);
      }

      readDebounceRef.current = setTimeout(() => {
        const candidate = findLatestVisibleMessage(container);
        if (!candidate) return;

        if (lastReadCandidateMessageIdRef.current === candidate.messageId) {
          return;
        }

        lastReadCandidateMessageIdRef.current = candidate.messageId;
        onReadCandidate(candidate.messageId, candidate.createdAt).catch((error) => {
          console.debug("failed to submit read candidate:", error);
        });
      }, READ_UPDATE_DEBOUNCE_MS);
    },
    [findLatestVisibleMessage, onReadCandidate],
  );

  // Bring the jump button and scroll anchoring in line with where the list is.
  // Whether it follows new messages is decided by whoever moved it.
  const syncScrollState = useCallback(
    (container: HTMLDivElement) => {
      historyScrollTopRef.current = container.scrollTop;
      const distance = distanceFromBottom(container);
      const following = isFollowingLatestRef.current;
      viewportRef.current?.setFollowing(following && !forceShowJumpToLatest);
      if (following && distance <= AT_BOTTOM_TOLERANCE_PX) pinnedScrollTopRef.current = container.scrollTop;
      // While following, our resize handler owns the position. Native scroll
      // anchoring remains available when the user is reading older messages.
      container.style.overflowAnchor = following ? "none" : "";
      setIsAwayFromLatest(distance > NEAR_BOTTOM_OFFSET_PX);
      if (following && !forceShowJumpToLatest) setNewMessagesSinceDetach(0);
    },
    [forceShowJumpToLatest],
  );

  /** Show the newest message, and keep it in view as the list changes. */
  const scrollToLatest = useCallback(() => {
    isFollowingLatestRef.current = true;
    const container = messagesContainerRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
    syncScrollState(container);
    scheduleReadCandidate(container);
  }, [syncScrollState, scheduleReadCandidate]);

  /**
   * Back to the newest message, for the jump button and for sending. A window of
   * older history is first swapped for the latest messages, so a message sent
   * from it lands in view rather than after a gap. Only then is there a promise.
   */
  const returnToLatest = useCallback((): Promise<void> | void => {
    setNewMessagesSinceDetach(0);
    if (!forceShowJumpToLatest) return scrollToLatest();

    // Follow from here, so the latest window is pinned in the commit that shows
    // it; scrolling up while it loads still keeps the reader where they are.
    isFollowingLatestRef.current = true;
    const container = messagesContainerRef.current;
    if (container) pinnedScrollTopRef.current = container.scrollTop;
    return onJumpToLatest().then(() => {
      if (isFollowingLatestRef.current) scrollToLatest();
    });
  }, [forceShowJumpToLatest, onJumpToLatest, scrollToLatest]);

  const requestOlderAtTop = useCallback(
    (container: HTMLDivElement) => {
      if (
        container.scrollTop <= TOP_LOAD_OFFSET_PX &&
        !isLoadingOlderMessages &&
        hasMoreOlderMessages &&
        !prependAnchorRef.current
      ) {
        const bounds = container.getBoundingClientRect();
        const rows = container.querySelectorAll<HTMLElement>("[data-message-id]");
        const visible = findLastMessageBefore(rows, bounds.top + 1) ?? rows[0];
        prependAnchorRef.current = {
          scrollHeight: container.scrollHeight,
          scrollTop: container.scrollTop,
          messageId: visible?.dataset.messageId,
          offset: visible ? visible.getBoundingClientRect().top - bounds.top : undefined,
        };

        loadOlderMessages().catch((err) => {
          prependAnchorRef.current = null;
          console.error("failed to load older messages:", err);
        });
      }
    },
    [isLoadingOlderMessages, hasMoreOlderMessages, loadOlderMessages],
  );

  // A window of older history (a jump) continues downward a page at a time, until
  // it reaches the latest messages. Rows added below leave the reader where they are.
  const requestNewerAtBottom = useCallback(
    (container: HTMLDivElement) => {
      if (
        isContextWindow &&
        hasMoreNewerMessages &&
        !isLoadingNewerMessages &&
        distanceFromBottom(container) <= TOP_LOAD_OFFSET_PX
      ) {
        loadNewerMessages().catch((err) => console.error("failed to load newer messages:", err));
      }
    },
    [isContextWindow, hasMoreNewerMessages, isLoadingNewerMessages, loadNewerMessages],
  );

  const handleScroll = useCallback(
    (e: Event) => {
      const container = e.target as HTMLDivElement;
      if (!container) return;
      const scrollingUp = container.scrollTop < historyScrollTopRef.current;
      const scrollingDown = container.scrollTop > historyScrollTopRef.current;

      // Content growth and explicit positioning do not request history. Only
      // moving upward from the last synchronized position does.
      if (distanceFromBottom(container) <= AT_BOTTOM_TOLERANCE_PX) {
        isFollowingLatestRef.current = true;
      } else if (container.scrollTop < pinnedScrollTopRef.current - 1) {
        isFollowingLatestRef.current = false;
      }

      syncScrollState(container);
      scheduleReadCandidate(container);
      if (scrollingUp) requestOlderAtTop(container);
      if (scrollingDown) requestNewerAtBottom(container);
    },
    [syncScrollState, scheduleReadCandidate, requestOlderAtTop, requestNewerAtBottom],
  );

  useEffect(() => {
    const container = messagesContainerRef.current;
    if (container) {
      // At either end, input asking for more cannot produce a native scroll
      // event. Honour that input without reacting to programmatic moves.
      const atBottom = () => distanceFromBottom(container) <= AT_BOTTOM_TOLERANCE_PX;
      const wheel = (event: WheelEvent) => {
        if (event.deltaY < 0 && container.scrollTop <= 0) requestOlderAtTop(container);
        if (event.deltaY > 0 && atBottom()) requestNewerAtBottom(container);
      };
      const key = (event: KeyboardEvent) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('input, textarea, [contenteditable="true"]')) return;
        if (["ArrowUp", "PageUp", "Home"].includes(event.key) && container.scrollTop <= 0) requestOlderAtTop(container);
        if (["ArrowDown", "PageDown", "End"].includes(event.key) && atBottom()) requestNewerAtBottom(container);
      };
      let touchY: number | null = null;
      const touchStart = (event: TouchEvent) => {
        touchY = event.touches[0]?.clientY ?? null;
      };
      const touchMove = (event: TouchEvent) => {
        const next = event.touches[0]?.clientY ?? null;
        if (touchY !== null && next !== null && next > touchY && container.scrollTop <= 0) requestOlderAtTop(container);
        if (touchY !== null && next !== null && next < touchY && atBottom()) requestNewerAtBottom(container);
        touchY = next;
      };
      container.addEventListener("scroll", handleScroll, { passive: true });
      container.addEventListener("wheel", wheel, { passive: true });
      container.addEventListener("keydown", key);
      container.addEventListener("touchstart", touchStart, { passive: true });
      container.addEventListener("touchmove", touchMove, { passive: true });
      scheduleReadCandidate(container);
      return () => {
        container.removeEventListener("scroll", handleScroll);
        container.removeEventListener("wheel", wheel);
        container.removeEventListener("keydown", key);
        container.removeEventListener("touchstart", touchStart);
        container.removeEventListener("touchmove", touchMove);
      };
    }
  }, [handleScroll, requestOlderAtTop, requestNewerAtBottom, scheduleReadCandidate]);

  // also a layout effect: restoring the anchor after paint shows a frame of the
  // list jumping before it settles back on the message the user was reading
  useLayoutEffect(() => {
    if (isLoadingOlderMessages) return;

    const anchor = prependAnchorRef.current;
    const container = messagesContainerRef.current;
    if (!anchor || !container) return;

    const row = anchor.messageId
      ? container.querySelector<HTMLElement>(`[data-message-id="${anchor.messageId}"]`)
      : null;
    if (row && anchor.offset !== undefined) {
      // Paging can discard the far end of a bounded window. Its total height
      // no longer tells us how much was prepended; the visible row still does.
      container.scrollTop += row.getBoundingClientRect().top - container.getBoundingClientRect().top - anchor.offset;
    } else {
      const delta = container.scrollHeight - anchor.scrollHeight;
      container.scrollTop = anchor.scrollTop + delta;
    }

    prependAnchorRef.current = null;
    syncScrollState(container);
    scheduleReadCandidate(container);
  }, [isLoadingOlderMessages, messages.length, syncScrollState, scheduleReadCandidate]);

  // a layout effect so the stale channel's jump-to-latest button never paints
  useLayoutEffect(() => {
    isFollowingLatestRef.current = true;
    pinnedScrollTopRef.current = messagesContainerRef.current?.scrollTop ?? 0;
    setIsAwayFromLatest(false);
    setNewMessagesSinceDetach(0);
    prependAnchorRef.current = null;
    lastReadCandidateMessageIdRef.current = null;
  }, [channelId, initialScrollMessageId]);

  // Only a first load resets positioning; a refresh keeps its visible messages in place.
  useLayoutEffect(() => {
    if (!isLoadingChannelMessages || renderedChannelId === channelId) return;
    initialScrollKeyRef.current = null;
    setNewMessagesSinceDetach(0);
  }, [isLoadingChannelMessages, renderedChannelId, channelId]);

  // position the list before the browser paints. doing this in a passive effect
  // (or a rAF) lets one frame through with the list scrolled to the top, which
  // reads as the channel snapping from top to bottom on every open
  useLayoutEffect(() => {
    if (renderedChannelId !== channelId) return;
    if (initialScrollKeyRef.current === initialScrollKey) return;

    const container = messagesContainerRef.current;
    if (!container) return;

    if (initialScrollMessageId) {
      const targetElement = container.querySelector<HTMLElement>(`[data-message-id="${initialScrollMessageId}"]`);
      if (targetElement) {
        centreInList(container, targetElement);
      } else {
        container.scrollTop = container.scrollHeight;
      }
    } else {
      container.scrollTop = container.scrollHeight;
    }

    // Opening at the read marker is reading history, unless the marker sits so
    // close to the end that the list is at its newest message anyway.
    isFollowingLatestRef.current = !initialScrollMessageId || distanceFromBottom(container) <= AT_BOTTOM_TOLERANCE_PX;
    initialScrollKeyRef.current = initialScrollKey;
    syncScrollState(container);
    scheduleReadCandidate(container);
  }, [
    initialScrollKey,
    renderedChannelId,
    channelId,
    initialScrollMessageId,
    messages.length,
    syncScrollState,
    scheduleReadCandidate,
  ]);

  // Follow content and viewport growth without mistaking a GIF, image load or
  // taller composer for the user scrolling away. Actual scroll events retain
  // control of whether we are following the latest messages.
  useLayoutEffect(() => {
    const container = messagesContainerRef.current;
    const content = messagesContentRef.current;
    if (!container || !content || renderedChannelId !== channelId) return;

    const followLatest = () => {
      if (
        !isFollowingLatestRef.current ||
        forceShowJumpToLatest ||
        prependAnchorRef.current ||
        isLoadingOlderMessages ||
        jumpToMessageId
      )
        return;
      container.scrollTop = container.scrollHeight;
      syncScrollState(container);
      scheduleReadCandidate(container);
    };

    followLatest();
    const observer = new ResizeObserver(followLatest);
    observer.observe(content);
    observer.observe(container);
    // Media can finish loading between layout and the observer notification.
    container.addEventListener("load", followLatest, true);
    container.addEventListener("loadedmetadata", followLatest, true);
    return () => {
      observer.disconnect();
      container.removeEventListener("load", followLatest, true);
      container.removeEventListener("loadedmetadata", followLatest, true);
    };
  }, [
    channelId,
    renderedChannelId,
    isLoadingChannelMessages,
    isLoadingOlderMessages,
    forceShowJumpToLatest,
    jumpToMessageId,
    syncScrollState,
    scheduleReadCandidate,
  ]);

  useEffect(() => {
    if (!jumpToMessageId) return;

    const container = messagesContainerRef.current;
    const jumpTarget = container?.querySelector<HTMLElement>(`[data-message-id="${jumpToMessageId}"]`);
    if (!container || !jumpTarget) return;

    const frame = requestAnimationFrame(() => {
      // Finish positioning before clearing the jump guard, so following cannot
      // resume from the old bottom partway through an animated jump.
      centreInList(container, jumpTarget);
      highlightedMessageRef.current?.classList.remove("bg-foreground/10");
      jumpTarget.classList.add("bg-foreground/10");
      highlightedMessageRef.current = jumpTarget;

      if (highlightTimeoutRef.current) {
        clearTimeout(highlightTimeoutRef.current);
      }

      highlightTimeoutRef.current = setTimeout(() => {
        jumpTarget.classList.remove("bg-foreground/10");
        highlightedMessageRef.current = null;
        highlightTimeoutRef.current = null;
      }, 2000);

      onJumpMessageHandled();

      // a jump to one of the newest messages carries on following; any other reads history
      isFollowingLatestRef.current = distanceFromBottom(container) <= AT_BOTTOM_TOLERANCE_PX;
      syncScrollState(container);
      scheduleReadCandidate(container);
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpToMessageId, messages.length, onJumpMessageHandled, syncScrollState, scheduleReadCandidate]);

  // Messages arriving at the bottom: pinned to while following, otherwise counted
  // on the jump button. Detected by the newest row changing rather than the count
  // growing, so older history loaded above is never mistaken for new messages.
  useLayoutEffect(() => {
    const previous = newestRowRef.current;
    const newestId = messages.length > 0 ? messages[messages.length - 1].id : null;
    newestRowRef.current = { channelId: renderedChannelId, messageId: newestId };

    // another channel's list swapping in is a fresh start, not new messages, and an
    // edit, a reaction or older history loading leaves the newest row as it was
    if (previous.channelId !== renderedChannelId || newestId === null || newestId === previous.messageId) return;
    // the next page of an older window landing below is history, not messages arriving;
    // live ones don't join a window of older history, so nothing else lands meanwhile
    if (isLoadingNewerMessages) return;

    if (isFollowingLatestRef.current && !forceShowJumpToLatest && !jumpToMessageId) {
      // Pin before paint, using the state from before the message arrived.
      if (!prependAnchorRef.current && !isLoadingOlderMessages) scrollToLatest();
      return;
    }

    // A confirmed send replacing its pending row, a deleted last message or a
    // swapped window leaves no previous newest row to count from: nothing arrived.
    const previousIndex = messages.findIndex((message) => message.id === previous.messageId);
    if (previousIndex !== -1) setNewMessagesSinceDetach((count) => count + messages.length - 1 - previousIndex);
  }, [
    messages,
    renderedChannelId,
    isLoadingOlderMessages,
    isLoadingNewerMessages,
    forceShowJumpToLatest,
    jumpToMessageId,
    scrollToLatest,
  ]);

  useEffect(() => {
    return () => {
      if (readDebounceRef.current) {
        clearTimeout(readDebounceRef.current);
      }

      if (highlightTimeoutRef.current) {
        clearTimeout(highlightTimeoutRef.current);
      }
    };
  }, []);

  const { recordEmojiUse } = useEmojiUsage();

  // the user's pinned, then most used, emoji that can still be reacted with, for every message's hover toolbar
  const quickReactions = useQuickReactions();

  /** React to a message, counting the emoji towards quick reactions unless it is being taken back. */
  const react = useCallback(
    (message: IMessage, reaction: IMessageReactionInput, toggle: boolean) => {
      const key = reactionKey(reaction);
      if (!message.reactions?.some((entry) => entry.me && entry.emojiKey === key)) recordEmojiUse([key]);
      return toggle ? toggleReaction(message.id, reaction) : addReaction(message.id, reaction);
    },
    [addReaction, toggleReaction, recordEmojiUse],
  );

  // Draft and scroll UI changes do not rebuild the loaded message tree.
  const renderedMessages = useMemo(
    () =>
      messageRows.map((row, index) => {
        const { message, createdAtMs, startsGroup, endsGroup } = row;
        const authorId = message.createdBy;
        const isMessagePinned = pinnedMessages.includes(message.id);

        return (
          <Fragment key={message.id}>
            {Number.isFinite(createdAtMs) &&
              (index === 0 || !isSameCalendarDay(messageRows[index - 1].createdAtMs, createdAtMs)) && (
                <div
                  className="my-4 flex items-center gap-3"
                  role="separator"
                  aria-label={formatMessageDay(createdAtMs, today)}>
                  <div className="h-px flex-1 bg-white/10" />
                  <span
                    title={new Intl.DateTimeFormat(undefined, { dateStyle: "full" }).format(createdAtMs)}
                    className="shrink-0 text-xs font-medium text-white/50">
                    {formatMessageDay(createdAtMs, today)}
                  </span>
                  <div className="h-px flex-1 bg-white/10" />
                </div>
              )}
            {row.showUnreadDivider && (
              <div className="my-3 flex items-center gap-2" role="separator" aria-label="New messages">
                <div className="h-px flex-1 bg-red-500/60" />
                <span className="shrink-0 rounded-sm bg-red-500 px-1.5 py-0.5 text-[10px] font-bold uppercase leading-none tracking-wide text-white">
                  New
                </span>
              </div>
            )}

            {message.systemType ? (
              <div
                id={`message-${message.id}`}
                data-message-id={message.id}
                data-message-created-at={createdAtMs}
                data-message-system-type={message.systemType}
                className="my-2 flex items-start gap-3 rounded-lg px-3 py-2 text-sm text-foreground/65">
                {message.systemType === "calendar_event_reminder" ? (
                  <CalendarDays size={18} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
                ) : (
                  <UserPlus size={18} className="mt-0.5 shrink-0 text-emerald-400" aria-hidden="true" />
                )}
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className="sr-only">Server event: </span>
                  <MessageContent content={message.content} customEmojiByName={customEmojiByName} />
                </div>
                {Number.isFinite(createdAtMs) && (
                  <time
                    dateTime={new Date(createdAtMs).toISOString()}
                    className="mt-0.5 shrink-0 text-[10px] tabular-nums text-foreground/40">
                    {formatMessageTime(createdAtMs)}
                  </time>
                )}
              </div>
            ) : (
              <MessageMenu message={message} isPinned={isMessagePinned} handlers={actionHandlers}>
                {(actions) => (
                  <div
                    id={`message-${message.id}`}
                    data-message-id={message.id}
                    data-message-created-at={createdAtMs}
                    data-pinned={isMessagePinned || undefined}
                    className={`relative p-2 rounded-lg transition-colors group ${
                      startsGroup ? `flex gap-3 ${endsGroup ? "" : "pb-0.5"}` : "pl-[60px] py-0.5"
                    } ${index === 0 ? "" : startsGroup ? "mt-3" : "mt-0"} ${
                      // pinned messages keep a soft tint (and room for the pin on the right) so they stand out
                      // one that also shows where it stands at other instances keeps that at the row's edge,
                      // in line with every other message's, and its pin moves in beside it
                      isMessagePinned
                        ? "pr-9 has-[[data-federation-delivery]]:pr-2 bg-cyan-400/15 ring-1 ring-inset ring-cyan-400/30 hover:bg-cyan-400/20"
                        : "hover:bg-white/5"
                    } ${
                      // an urgent message stays marked after it has been read, so
                      // scrolling back still shows which message was the urgent one
                      message.isUrgent ? `border-l-2 border-red-500 ${isMessagePinned ? "" : "bg-red-500/5"}` : ""
                    }`}>
                    {startsGroup && authorId === null ? (
                      <UserAvatar name="Deleted user" size="md" />
                    ) : startsGroup && authorId !== null ? (
                      <UserMenu
                        userId={authorId}
                        profileOnDoubleClick
                        dragToSplit
                        username={message.author?.username}
                        serverId={currentServer?.id}
                        cardSide="right"
                        cardAlign="start">
                        <div className="flex-shrink-0 cursor-pointer hover:drop-shadow-md transition-all">
                          {/* the avatar prefers the live record, so a new or removed picture shows without a reload */}
                          <UserAvatar
                            user={message.author ?? undefined}
                            userId={authorId}
                            name={message.author?.username || "Unknown"}
                            size="md"
                          />
                        </div>
                      </UserMenu>
                    ) : (
                      /* grouped messages reveal their timestamp in the gutter on hover; the whole
                       gutter, as Inter sets a 12-hour "09:17 AM" wider than 44px */
                      <span className="pointer-events-none absolute left-0 top-0.5 flex h-[21px] w-[54px] items-center justify-end whitespace-nowrap text-[10px] tabular-nums text-white/40">
                        <time
                          dateTime={Number.isFinite(createdAtMs) ? new Date(createdAtMs).toISOString() : undefined}
                          className="opacity-0 transition-opacity group-hover:opacity-100">
                          {formatMessageTime(createdAtMs)}
                        </time>
                      </span>
                    )}
                    <div className="flex-1 min-w-0">
                      {message.replyTo && (
                        <MessageReferencePreview
                          reference={message.replyTo}
                          kind="reply"
                          customEmojiByName={customEmojiByName}
                          onJump={jumpToReply}
                        />
                      )}

                      {message.forwardedFrom && (
                        <MessageReferencePreview
                          reference={message.forwardedFrom}
                          kind="forward"
                          customEmojiByName={customEmojiByName}
                        />
                      )}

                      {startsGroup && (
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 mb-1">
                          {authorId === null ? (
                            <span className="font-semibold text-sm text-foreground/60">Deleted user</span>
                          ) : (
                            <UserMenu
                              userId={authorId}
                              profileOnDoubleClick
                              dragToSplit
                              username={message.author?.username}
                              serverId={currentServer?.id}
                              cardSide="right"
                              cardAlign="start">
                              <span
                                title={message.author?.username}
                                className={`min-w-0 [overflow-wrap:anywhere] font-semibold text-sm cursor-pointer hover:underline ${
                                  isPrivate ? "text-white" : ""
                                }`}>
                                {getDisplayName(
                                  authorId,
                                  isPrivate ? null : currentServer?.id,
                                  message.author?.username || "Unknown",
                                )}
                              </span>
                            </UserMenu>
                          )}
                          <BotBadge isBot={message.author?.isBot} />
                          <span className="text-white/50 text-xs flex items-center gap-2">
                            {formatMessageTime(createdAtMs)}

                            {/* for every message of the run, which say nothing of their own under it */}
                            <MessageRunSendStatus messages={row.run} />
                          </span>
                        </div>
                      )}
                      {hideable(
                        message,
                        /* Where it stands at other instances sits at the right of every message, on its
                         first line, so down a conversation they form one column. The row leaves room
                         for a pin beside it (`group-data-[pinned]`). */
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            {editingMessageId === message.id ? (
                              <div
                                className="mt-0.5"
                                onKeyDown={(event) => {
                                  if (event.key === "Escape" && !event.defaultPrevented) {
                                    event.preventDefault();
                                    cancelEditing();
                                  }
                                }}>
                                <MessageInput
                                  inputRef={editInputRef}
                                  value={editDraft}
                                  onChange={setEditDraft}
                                  onSend={() => void commitEdit()}
                                  allowCommands={false}
                                  trackEmojiUsage={false}
                                  placeholder="Edit message"
                                  sendLabel="save message"
                                />
                                <p className="mt-1 text-[11px] text-white/40">
                                  escape to{" "}
                                  <button
                                    type="button"
                                    onClick={cancelEditing}
                                    className="underline hover:text-white/70">
                                    cancel
                                  </button>{" "}
                                  · enter to{" "}
                                  <button
                                    type="button"
                                    onClick={() => void commitEdit()}
                                    className="underline hover:text-white/70">
                                    save
                                  </button>
                                </p>
                              </div>
                            ) : (
                              <div
                                className={`text-foreground/90 text-sm [overflow-wrap:anywhere] whitespace-pre-wrap ${startsGroup ? "leading-relaxed" : "leading-normal"} ${message.isFailed ? "opacity-60 text-rose-400" : ""} ${message.isPending ? "opacity-70 italic" : ""}`}>
                                {message.invite ? (
                                  <ServerInviteCard message={message} invite={message.invite} />
                                ) : message.poll ? (
                                  <PollCard
                                    message={message}
                                    poll={message.poll}
                                    canVote={canAddReactions}
                                    canEnd={message.poll.createdBy === currentUserId || canManageMessages}
                                  />
                                ) : (
                                  <MessageContent content={message.content} customEmojiByName={customEmojiByName} />
                                )}
                                {message.isEdited && <span className="ml-1 text-[10px] text-white/30">(edited)</span>}
                              </div>
                            )}
                            {message.media && message.media.length > 0 && (
                              <div className="flex flex-wrap gap-2 mt-1">
                                {message.media.map((attachment: IMedia, i: number) => (
                                  <MessageAttachment key={attachment.url ?? i} attachment={attachment} />
                                ))}
                              </div>
                            )}
                            {message.queued?.state === "failed" && (
                              <QueuedMessageFailure message={message} queued={message.queued} />
                            )}
                          </div>
                          <FederationDeliveryBadge
                            kind="message"
                            id={message.id}
                            loaded={message.delivery}
                            queued={message.queued}
                            size={14}
                            className={`h-[1lh] text-sm group-data-[pinned]:ml-6 ${startsGroup ? "leading-relaxed" : "leading-normal"}`}
                          />
                        </div>,
                      )}

                      <MessageReactions
                        reactions={message.reactions ?? []}
                        canReact={canAddReactions && !message.isPending && !message.isFailed}
                        serverId={serverIdForNames}
                        onAdd={(reaction) => react(message, reaction, false)}
                        onToggle={(reaction) => react(message, reaction, true)}
                      />
                    </div>

                    {isMessagePinned && (
                      <span
                        title="Pinned message"
                        className={`absolute right-3 group-has-[[data-federation-delivery]]:right-8 ${startsGroup ? "top-2.5" : "top-1"} text-cyan-400`}>
                        <Pin size={14} aria-hidden="true" />
                        <span className="sr-only">Pinned message</span>
                      </span>
                    )}

                    {editingMessageId !== message.id && (
                      <MessageActions
                        actions={actions}
                        canReact={canAddReactions && !message.isPending && !message.isFailed}
                        onAddReaction={(reaction) => react(message, reaction, false)}
                        quickReactions={quickReactions}
                        reactions={message.reactions}
                        onToggleReaction={(reaction) => react(message, reaction, true)}
                        isFirstRow={index === 0}
                      />
                    )}
                  </div>
                )}
              </MessageMenu>
            )}
          </Fragment>
        );
      }),
    [
      messageRows,
      today,
      pinnedMessages,
      actionHandlers,
      isPrivate,
      jumpToReply,
      customEmojiByName,
      editingMessageId,
      editDraft,
      cancelEditing,
      commitEdit,
      canAddReactions,
      canManageMessages,
      currentUserId,
      react,
      quickReactions,
      hideable,
      getDisplayName,
      currentServer?.id,
      serverIdForNames,
    ],
  );

  return (
    <div
      className="relative flex-1 flex flex-col min-h-0 min-w-0"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}>
      {/* Messages Area */}
      <div data-message-area className="relative flex flex-1 flex-col min-h-0">
        <div
          ref={messagesContainerRef}
          data-message-scroll
          // Keep scrolled messages out of the typing strip while the scrollbar continues down its right edge.
          style={{
            clipPath:
              "polygon(0 0, 100% 0, 100% 100%, calc(100% - 1rem) 100%, calc(100% - 1rem) calc(100% - 1rem), 0 calc(100% - 1rem))",
          }}
          // `relative` holds what is positioned in a message, such as a screen reader's label, to the list:
          // anchored outside it, one would not scroll with the list and would stretch the pane behind it.
          className="relative min-h-0 flex-1 min-w-0 overflow-y-auto overflow-x-hidden p-4 custom-scrollbar">
          {/* Only the message area waits; the channel header and composer stay in place. */}
          {isLoadingChannelMessages && renderedChannelId !== channelId ? (
            <MessageListSkeleton />
          ) : messages.length === 0 ? (
            /* Show empty state when no messages */
            <div className="flex items-center justify-center h-full">
              <p className="text-white/40">No messages yet</p>
            </div>
          ) : (
            <div ref={messagesContentRef}>
              {/* loading indicator at top when paginating */}
              {isLoadingOlderMessages && (
                <div className="flex justify-center items-center py-4 mb-4">
                  <RefractLoader size={20} className="text-primary" />
                  <span className="text-white/50 text-sm ml-2">Loading older messages...</span>
                </div>
              )}

              {renderedMessages}
              {isLoadingNewerMessages && (
                <div className="flex justify-center items-center py-4 mt-4">
                  <RefractLoader size={20} className="text-primary" />
                  <span className="text-white/50 text-sm ml-2">Loading newer messages...</span>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        <TypingIndicator channelId={channelId} serverId={serverIdForNames} />

        {/* the list can still be the previous channel's for a commit, and its button must not show */}
        {renderedChannelId === channelId &&
          (isAwayFromLatest || forceShowJumpToLatest || newMessagesSinceDetach > 0) && (
            <button
              onClick={() =>
                void returnToLatest()?.catch((error) => reportFailure(error, "Couldn't load the latest messages."))
              }
              className="absolute bottom-4 right-4 z-10 inline-flex items-center gap-2 rounded-md border border-border bg-popover px-3 py-2 text-xs font-medium text-popover-foreground shadow-md transition-colors hover:bg-accent hover:text-accent-foreground"
              title="Jump to latest messages">
              <ArrowDown size={14} />
              Jump to latest
              {newMessagesSinceDetach > 0 && (
                <span className="rounded-sm bg-primary px-1.5 py-0.5 text-[11px] text-primary-foreground">
                  {newMessagesSinceDetach}
                </span>
              )}
            </button>
          )}
      </div>

      {/* Message Input Area */}
      <div data-message-composer className="relative px-4 border-t border-white/10 bg-white/5 shrink-0">
        {replyTarget && (
          <div className="flex items-center gap-2 pt-3 text-xs text-foreground/60">
            <CornerUpLeft size={13} className="shrink-0" />
            <span className="shrink-0">replying to</span>
            <span className="max-w-[35%] truncate font-medium text-foreground/80">
              {replyTarget.systemType
                ? "Server event"
                : replyTarget.createdBy === null
                  ? "Deleted user"
                  : getDisplayName(replyTarget.createdBy, serverIdForNames, replyTarget.author?.username ?? "someone")}
            </span>
            <span className="min-w-0 flex-1 truncate text-foreground/40">{replyTarget.content}</span>
            <button
              type="button"
              onClick={() => setReplyTarget(null)}
              title="cancel reply"
              className="shrink-0 text-foreground/40 transition-colors hover:text-foreground">
              <X size={13} />
            </button>
          </div>
        )}

        {attachmentError && (
          <div className="flex items-center gap-2 pt-3">
            <span className="flex-1 text-xs text-rose-300">{attachmentError}</span>
            <button
              type="button"
              onClick={() => setAttachmentError(null)}
              className="text-rose-300/70 hover:text-rose-200 transition-colors"
              title="dismiss">
              <X size={12} />
            </button>
          </div>
        )}

        {/* pending attachment preview strip */}
        {pendingAttachments.length > 0 && (
          <div className="flex gap-2 pt-3 pb-1 flex-wrap">
            {pendingAttachments.map((attachment) => {
              const isImage = attachment.file.type.startsWith("image/");
              return (
                <div
                  key={attachment.id}
                  className="relative flex items-center gap-2 rounded-lg border border-white/20 bg-white/10 overflow-hidden">
                  {isImage ? (
                    <img
                      src={attachment.previewUrl}
                      alt={attachment.file.name}
                      className="h-16 w-16 object-cover rounded-lg"
                    />
                  ) : (
                    <div className="h-16 w-16 flex flex-col items-center justify-center gap-1 text-white/60">
                      <FileIcon size={20} />
                      <span className="text-[10px] truncate w-14 text-center px-1">{attachment.file.name}</span>
                    </div>
                  )}

                  {/* upload state overlay */}
                  {attachment.uploading && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/50 rounded-lg">
                      <Loader size={16} className="text-white animate-spin" />
                    </div>
                  )}
                  {attachment.error && (
                    <div className="absolute inset-0 flex items-center justify-center bg-red-900/60 rounded-lg">
                      <span className="text-[10px] text-red-300">failed</span>
                    </div>
                  )}

                  {/* remove button */}
                  <button
                    type="button"
                    onClick={() => removeAttachment(attachment.id)}
                    className="absolute top-0.5 right-0.5 rounded-full bg-black/60 p-0.5 text-white/70 hover:text-white transition-colors"
                    title="remove">
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {slowMode && canSendMessages ? (
          <div
            data-testid="slow-mode-hint"
            className="flex items-center gap-1.5 pt-2 text-[11px] text-white/50"
            title={`Slow mode: one message every ${describeSlowMode(slowMode.seconds)}`}>
            <Timer size={12} />
            {isCoolingDown
              ? `Slow mode - you can send again in ${formatCountdown(slowModeRemaining)}`
              : `Slow mode is on: one message every ${describeSlowMode(slowMode.seconds)}`}
          </div>
        ) : null}

        <div className="relative min-h-[72px] py-3 flex items-center">
          <div className="min-w-0 flex-1">
            <MessageInput
              value={messageInput}
              onChange={setMessageInput}
              onSend={handleSendWithMedia}
              disabled={!canSendMessages}
              canSend={canSubmitMessage}
              sendDisabled={hasBlockingAttachments || isCoolingDown || isSending}
              placeholder={
                messagingRefusal === "messaging_blocked"
                  ? "You can't message this person."
                  : messagingRefusal === "messaging_not_allowed"
                    ? `You aren't friends with ${channelName}, so you can't message them.`
                    : timedOutUntil !== null
                      ? `You are timed out until ${new Date(timedOutUntil).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
                      : canSendMessages
                        ? isPrivate
                          ? `message ${channelName}`
                          : `message #${channelName}`
                        : "You do not have permission to send messages"
              }
              onFileSelect={canUploadFiles ? handleFileSelect : undefined}
              onRemoveLastAttachment={
                pendingAttachments.length
                  ? () => {
                      const last = pendingAttachmentsRef.current.at(-1);
                      if (last) removeAttachment(last.id);
                    }
                  : undefined
              }
              onCreatePoll={onCreatePoll ? () => setIsPollDialogOpen(true) : undefined}
              onEditLastMessage={editableOwnMessage ? editMostRecentOwnMessage : undefined}
              inputRef={composerRef}
            />
          </div>
        </div>
      </div>

      <DeleteMessageDialog
        message={pendingDelete}
        onCancel={() => setPendingDelete(null)}
        onConfirm={(message) => {
          setPendingDelete(null);
          removeMessage(message);
        }}
      />

      <ForwardMessageDialog message={forwardTarget} onClose={() => setForwardTarget(null)} />

      {onCreatePoll && (
        <CreatePollDialog
          open={isPollDialogOpen}
          onOpenChange={setIsPollDialogOpen}
          onSubmit={async (poll) => {
            // a poll is posted like a message, so it too returns to the newest one
            await Promise.resolve(returnToLatest()).catch((error) =>
              console.error("failed to load the latest messages before posting a poll:", error),
            );
            return onCreatePoll(poll);
          }}
        />
      )}

      {/* drag-and-drop target covering the whole text channel */}
      {isDraggingFiles && (
        <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-cyan-300/60 bg-slate-950/70">
          <Upload size={28} className="text-cyan-200" />
          <p className="text-sm font-medium text-white">
            Drop to attach {isPrivate ? `to ${channelName}` : `to #${channelName}`}
          </p>
          <p className="text-xs text-white/60">
            up to {uploadLimits.maxAttachmentsPerMessage} files per message · {formatFileSizeLimit(uploadLimits)} per
            file
          </p>
        </div>
      )}
    </div>
  );
}
