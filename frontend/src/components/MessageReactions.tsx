import { useRef, useState } from "react";
import { SmilePlus } from "lucide-react";
import { IMessageReaction, IMessageReactionInput } from "@refract-chat/sdk";

import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { EmojiPickerPanel } from "./EmojiPickerPanel";
import { useDisplayName } from "../hooks/useDisplayName";
import { getAssetUrl } from "../lib/media";

interface ReactionPickerProps {
  onPick: (reaction: IMessageReactionInput) => void;
  trigger: React.ReactNode;
}

/**
 * Reaction picker: the shared emoji panel in a popover.
 *
 * Shift-click keeps it open for multiple reactions without following the
 * trigger as new reaction chips move it along the row or onto another line.
 */
export function ReactionPicker({ onPick, trigger }: ReactionPickerProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef({ getBoundingClientRect: () => new DOMRect() });

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && triggerRef.current) {
      // Keep this opening's anchor even as reactions change the message layout.
      const rect = triggerRef.current.getBoundingClientRect();
      anchorRef.current = { getBoundingClientRect: () => rect };
    }
    setOpen(nextOpen);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverTrigger asChild ref={triggerRef}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent
        className="w-80 overflow-hidden border-foreground/20 bg-popover/95 p-0"
        align="end"
        side="top"
        sideOffset={8}
        collisionPadding={12}>
        <EmojiPickerPanel
          onSelect={(selection) =>
            onPick("emoji" in selection ? { emoji: selection.emoji } : { customEmojiId: selection.customEmojiId })
          }
          onRequestClose={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

interface MessageReactionsProps {
  reactions: IMessageReaction[];
  canReact: boolean;
  serverId?: number | null;
  onAdd: (reaction: IMessageReactionInput) => void;
  onToggle: (reaction: IMessageReactionInput) => void;
}

/**
 * The reaction bar under a message.
 *
 * Renders nothing at all when there are no reactions - the "add reaction"
 * button lives in the floating hover toolbar instead, so an un-reacted message
 * reserves no vertical space.
 */
export function MessageReactions({ reactions, canReact, serverId, onAdd, onToggle }: MessageReactionsProps) {
  const getDisplayName = useDisplayName();

  if (reactions.length === 0) return null;

  const toggleFromEntry = (entry: IMessageReaction) => {
    if (!canReact && !entry.me) return;
    if (entry.customEmoji) {
      onToggle({ customEmojiId: entry.customEmoji.id });
    } else if (entry.emoji) {
      onToggle({ emoji: entry.emoji });
    }
  };

  // unselectable, so text selected across messages copies without their reaction counts
  return (
    <div data-message-reactions className="mt-1 flex select-none flex-wrap items-center gap-1">
      {reactions.map((entry) => {
        const emojiLabel = entry.customEmoji ? `:${entry.customEmoji.name}:` : (entry.emoji ?? "");
        const names = (entry.users ?? []).map((user) => getDisplayName(user.id, serverId, user.username));

        return (
          <Tooltip key={entry.emojiKey} delayDuration={200}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-disabled={!canReact && !entry.me}
                onClick={() => toggleFromEntry(entry)}
                title={emojiLabel}
                aria-label={emojiLabel}
                aria-pressed={entry.me}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2 text-sm transition-colors ${
                  entry.me
                    ? "border-cyan-300/60 bg-cyan-500/20 text-cyan-100"
                    : "border-foreground/15 bg-foreground/5 text-foreground/70 hover:bg-foreground/10"
                } ${!canReact && !entry.me ? "cursor-not-allowed opacity-60" : ""}`}>
                {entry.customEmoji ? (
                  <img
                    src={getAssetUrl(entry.customEmoji.media) || undefined}
                    alt={emojiLabel}
                    loading="lazy"
                    className="h-6 w-6 object-contain"
                  />
                ) : (
                  <span className="text-[18px] leading-none">{entry.emoji}</span>
                )}
                <span className="tabular-nums">{entry.count}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent
              side="top"
              sideOffset={4}
              className="max-h-60 max-w-xs overflow-y-auto whitespace-pre-line break-words">
              {names.length > 0 ? names.join("\n") : emojiLabel}
            </TooltipContent>
          </Tooltip>
        );
      })}

      {canReact && (
        <ReactionPicker
          onPick={onAdd}
          trigger={
            <button
              type="button"
              title="add reaction"
              aria-label="add reaction"
              className="inline-flex h-8 items-center rounded-md border border-foreground/15 bg-foreground/5 px-2 text-foreground/50 opacity-0 transition-all hover:bg-foreground/10 hover:text-foreground group-hover:opacity-100 data-[state=open]:opacity-100">
              <SmilePlus size={18} />
            </button>
          }
        />
      )}
    </div>
  );
}
