import { CornerUpLeft, Forward, ImageIcon } from "lucide-react";
import { displayUserAddress, ICustomEmoji, IMessageReference } from "@refract-chat/sdk";

import { MessageContent } from "./MessageContent";
import { BotBadge } from "./BotBadge";

interface MessageReferencePreviewProps {
  reference: IMessageReference;
  kind: "reply" | "forward";
  customEmojiByName: Record<string, ICustomEmoji>;
  onJump?: (messageId: number) => void;
}

/**
 * The one-line preview above a reply, or the attribution above a forward.
 *
 * A reference whose message has been deleted still renders, saying so - the
 * alternative is a reply that silently looks like an ordinary message.
 */
export function MessageReferencePreview({ reference, kind, customEmojiByName, onJump }: MessageReferencePreviewProps) {
  const Icon = kind === "reply" ? CornerUpLeft : Forward;
  const canJump = !reference.unavailable && reference.id !== null && onJump !== undefined;
  const Container = canJump ? "button" : "div";

  return (
    <Container
      {...(canJump ? { type: "button" as const } : {})}
      onClick={canJump ? () => reference.id !== null && onJump?.(reference.id) : undefined}
      title={canJump ? "Jump to the original message" : undefined}
      aria-label={
        canJump
          ? `Jump to the original message${reference.author ? ` from ${reference.author.displayName || displayUserAddress(reference.author.username)}` : ""}`
          : undefined
      }
      className={`mb-0.5 flex w-full min-w-0 items-center gap-1.5 text-left text-xs text-foreground/50 ${
        canJump
          ? "cursor-pointer rounded hover:text-foreground/80 focus-visible:outline-2 focus-visible:outline-primary"
          : ""
      }`}>
      <Icon size={12} className="shrink-0" />

      {kind === "forward" && (
        <span className="shrink-0">forwarded{reference.channelName ? <> from #{reference.channelName}</> : null}</span>
      )}

      {reference.unavailable ? (
        <span className="italic text-foreground/35">original message unavailable</span>
      ) : (
        <>
          {reference.author && (
            <span className="shrink-0 font-medium text-foreground/70">
              {reference.author.displayName || displayUserAddress(reference.author.username)}
            </span>
          )}
          <BotBadge isBot={reference.author?.isBot} />

          <span className="min-w-0 flex-1 truncate text-left">
            {reference.content ? (
              <MessageContent
                content={reference.content}
                customEmojiByName={customEmojiByName}
                className="line-clamp-1"
                compact
              />
            ) : reference.hasAttachments ? (
              <span className="inline-flex items-center gap-1 italic text-foreground/40">
                <ImageIcon size={11} /> attachment
              </span>
            ) : (
              <span className="italic text-foreground/35">no content</span>
            )}
          </span>
        </>
      )}
    </Container>
  );
}
