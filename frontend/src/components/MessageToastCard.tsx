import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { isApiErrorResponse, type IChannel } from "@refract-chat/sdk";

import { PastedAttachmentChips, usePastedAttachments } from "./PastedAttachments";
import { UserAvatar } from "./UserAvatar";
import { MessageInput } from "./MessageInput";
import {
  preventToastClickAfterSwipe,
  TOAST_SPLIT_GUTTER,
  ToastDismissButton,
  ToastOpenButton,
  ToastSplitButton,
} from "./ToastControls";

/**
 * How long a toast being replied to waits without a keystroke or paste before
 * it closes anyway. Long enough to think about a reply; short enough that a
 * toast clicked into and forgotten does not sit on screen for good.
 */
export const REPLY_IDLE_MS = 30_000;

const RETRY_HINT = "Couldn't send - press enter to retry";

interface MessageToastCardProps {
  authorId?: number;
  authorName: string;
  /** "Server · #general" for a server channel; null for a direct message or an unknown channel */
  channelLabel: string | null;
  channel?: IChannel | null;
  /** already truncated and with mentions resolved to @names */
  preview: string;
  urgent?: boolean;
  onOpen: () => void;
  /** open it beside the conversation on screen instead; absent where that cannot be done */
  onOpenSplit?: () => void;
  /** resolves once the reply is sent; rejects so the card can show a retry */
  onReply: (content: string, mediaIds?: number[]) => Promise<void>;
  /** the reply box is in use: the card now closes itself after REPLY_IDLE_MS idle */
  onEngage: () => void;
  /** left without anything written: back to the ordinary auto-close */
  onDisengage: () => void;
  onDismiss: () => void;
}

/**
 * The toast raised for a message arriving somewhere the user is not looking.
 *
 * A custom card rather than sonner's title/description/icon slots: those lay
 * the icon out as a leading glyph with no reserved width, which let a 32px
 * avatar sit on top of the first line of text. Here the avatar is a flex child
 * that cannot shrink, so the text column always starts clear of it.
 *
 * Replying posts to the originating channel and opens it after delivery so
 * the conversation can continue there. Ctrl+V anywhere in the card attaches
 * copied images and files to the reply. The corner opposite the X opens the
 * conversation beside the one on screen, leaving that one where it is.
 */
export function MessageToastCard({
  authorId,
  authorName,
  channelLabel,
  channel = null,
  preview,
  urgent = false,
  onOpen,
  onOpenSplit,
  onReply,
  onEngage,
  onDisengage,
  onDismiss,
}: MessageToastCardProps) {
  const [draft, setDraft] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const inputRef = useRef<HTMLElement>(null);
  const sendingRef = useRef(false);
  const pasted = usePastedAttachments({ disabled: isSending });

  // set by every focus, keystroke and paste; each new value restarts the idle
  // countdown, and null means the reply box is not in use
  const [activity, setActivity] = useState<number | null>(null);
  const idleBarRef = useRef<HTMLDivElement>(null);
  const hasContent = draft.trim().length > 0 || pasted.attachments.length > 0;
  const canSend = hasContent && !isSending;

  const markActive = () => {
    if (activity === null) onEngage();
    setActivity(Date.now());
  };

  // sonner re-renders toasts with fresh callbacks; that must not restart the countdown
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (activity === null || isSending) return;
    const timer = setTimeout(() => dismissRef.current(), REPLY_IDLE_MS);
    const bar = idleBarRef.current?.animate([{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }], {
      duration: REPLY_IDLE_MS,
      fill: "forwards",
    });
    return () => {
      clearTimeout(timer);
      bar?.cancel();
    };
  }, [activity, isSending]);

  const send = async () => {
    const content = draft.trim();
    if (!canSend || sendingRef.current) return;

    sendingRef.current = true;
    setIsSending(true);
    setFailure(null);

    try {
      await onReply(content, await pasted.upload());
      setDraft("");
      pasted.clear();
      onOpen();
    } catch (error) {
      // keep the draft so the text the user typed is never lost to a failure
      setFailure(RETRY_HINT);
      // said in a toast of its own: this one cannot grow to fit a line of text
      if (isApiErrorResponse(error) && error.message) toast.error(error.message);
      setIsSending(false);
      setActivity(Date.now());
      inputRef.current?.focus();
    } finally {
      sendingRef.current = false;
    }
  };

  // files refused on paste are reported the same way, for the same reason
  useEffect(() => {
    if (!pasted.rejection) return;
    toast.error(pasted.rejection);
    pasted.clearRejection();
  }, [pasted.rejection]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      onDismiss();
    }
  };

  return (
    <div
      data-message-toast
      onClickCapture={preventToastClickAfterSwipe}
      onPaste={(event) => {
        if (pasted.handlePaste(event)) markActive();
      }}
      onKeyDown={handleKeyDown}
      className={`relative flex w-full min-w-0 cursor-pointer flex-col gap-3 rounded-xl border bg-popover/95 p-4 text-popover-foreground shadow-lg glass-menu ${
        urgent ? "border-red-500/50 ring-1 ring-red-500/30" : "border-foreground/10"
      }`}>
      {/* A full-card button keeps navigation keyboard accessible. The reply
      controls are siblings above it, so editing, sending and menus never
      bubble through a navigation handler. */}
      <ToastOpenButton
        onClick={onOpen}
        aria-label={channelLabel ? `Open ${channelLabel}` : `Open conversation with ${authorName}`}
        className="absolute inset-0 cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {onOpenSplit && <ToastSplitButton onOpenSplit={onOpenSplit} />}
      <ToastDismissButton onDismiss={onDismiss} />
      <div
        className={`pointer-events-none relative flex items-start gap-3 pr-6 ${onOpenSplit ? TOAST_SPLIT_GUTTER : ""}`}>
        <UserAvatar
          userId={authorId}
          name={authorName}
          size="md"
          className="shrink-0"
          avatarClassName={`w-10 h-10 border ${urgent ? "border-red-400/40" : "border-foreground/15"}`}
        />

        {/* min-w-0 lets the truncation below actually bite instead of the
        column growing to fit the longest line */}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {urgent && (
              <span className="shrink-0 rounded-sm bg-red-500 px-1 text-[10px] font-bold uppercase leading-4 tracking-wide text-white">
                Urgent
              </span>
            )}
            <span title={authorName} className="min-w-0 max-w-full truncate text-sm font-semibold leading-5">
              {authorName}
            </span>
            {channelLabel && (
              <span title={channelLabel} className="min-w-0 max-w-full truncate text-xs text-foreground/50">
                {channelLabel}
              </span>
            )}
          </div>
          <div
            title={preview}
            className="mt-1 line-clamp-4 whitespace-pre-wrap text-sm leading-5 text-foreground/70 [overflow-wrap:anywhere]">
            {preview}
          </div>
        </div>
      </div>

      <div
        className="relative flex min-w-0 cursor-auto items-center gap-2"
        onPointerDown={(event) => event.stopPropagation()}>
        <PastedAttachmentChips
          attachments={pasted.attachments}
          onRemove={pasted.remove}
          disabled={isSending}
          size="sm"
          className="max-w-[20%] shrink-0 flex-nowrap overflow-x-auto p-1.5"
        />
        <div
          // a fixed height, as sonner measures the toast once; a second line scrolls within it
          className="min-w-0 flex-1 [&_.message-input-shell]:h-12 [&_.message-input-shell]:rounded-2xl [&_.message-input-field]:max-h-8"
          onFocus={markActive}
          onBlur={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            // clicked in and away without writing anything: nothing to protect
            if (hasContent || isSending) return;
            setActivity(null);
            onDisengage();
          }}>
          <MessageInput
            inputRef={inputRef}
            channel={channel}
            allowCommands={false}
            value={draft}
            onChange={(value) => {
              setDraft(value);
              setFailure(null);
              pasted.clearRejection();
              markActive();
            }}
            onSend={() => void send()}
            onFileSelect={(files) => {
              pasted.add(files);
              markActive();
            }}
            onRemoveLastAttachment={
              pasted.attachments.length ? () => pasted.remove(pasted.attachments.length - 1) : undefined
            }
            disabled={isSending}
            canSend={hasContent}
            placeholder={failure ? RETRY_HINT : `Reply to ${authorName}`}
            sendLabel="send reply"
          />
        </div>
        {isSending && <Loader2 size={16} aria-label="Sending reply" className="shrink-0 animate-spin" />}
      </div>

      {/* time left before an idle reply closes the toast */}
      {activity !== null && (
        <div
          ref={idleBarRef}
          aria-hidden
          className="pointer-events-none absolute bottom-0 left-0 h-0.5 w-full origin-left bg-foreground/30"
        />
      )}
    </div>
  );
}
