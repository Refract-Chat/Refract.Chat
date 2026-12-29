import { SmilePlus } from "lucide-react";
import type { IMessageReaction, IMessageReactionInput, QuickReaction } from "@refract-chat/sdk";

import { ReactionPicker } from "./MessageReactions";
import type { MessageAction } from "./useMessageActions";
import { getAssetUrl } from "../lib/media";

export type { QuickReaction };

interface MessageActionsProps {
  actions: MessageAction[];
  canReact: boolean;
  onAddReaction: (reaction: IMessageReactionInput) => void;
  quickReactions?: QuickReaction[];
  /** the message's reactions, so a quick reaction already given shows as pressed */
  reactions?: IMessageReaction[];
  /** a quick reaction adds the emoji, or takes back one already given */
  onToggleReaction?: (reaction: IMessageReactionInput) => void;
}

/**
 * Hover toolbar for a message.
 *
 * Renders the subset of the shared action list flagged `inToolbar`, so it can
 * never offer something the right-click menu does not, or vice versa. To the
 * left of the reaction picker sit the user's most used emoji, one click each.
 *
 * Absolutely positioned on purpose: an inline toolbar that is merely
 * transparent still occupies a row under every message, which pushes the whole
 * list apart. Taking it out of flow means an un-hovered message costs nothing.
 *
 * It stays while its emoji picker is open, wherever the pointer goes, and shows
 * for keyboard focus. Not for any focus: closing the picker hands focus back to
 * its button, which would leave the toolbar on a message no longer hovered.
 *
 * Unselectable: every message carries one, hidden or not, so text selected
 * across messages would otherwise copy its quick-reaction emoji.
 */
export function MessageActions({
  actions,
  canReact,
  onAddReaction,
  quickReactions = [],
  reactions = [],
  onToggleReaction,
}: MessageActionsProps) {
  const toolbarActions = actions.filter((action) => action.inToolbar);

  if (!canReact && toolbarActions.length === 0) return null;

  return (
    <div
      data-message-actions
      className="pointer-events-none absolute -top-8 right-3 z-10 flex select-none items-center gap-0.5 rounded-lg border border-foreground/15 bg-popover/95 p-0.5 opacity-0 shadow-lg transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
      {canReact && onToggleReaction && quickReactions.length > 0 && (
        <>
          {quickReactions.map((quick) => {
            const given = reactions.some((entry) => entry.me && entry.emojiKey === quick.key);
            return (
              <button
                key={quick.key}
                type="button"
                onClick={() => onToggleReaction(quick.reaction)}
                title={`React with ${quick.label}`}
                aria-label={`React with ${quick.label}`}
                aria-pressed={given}
                className={`inline-flex h-7 w-7 items-center justify-center rounded transition-colors hover:bg-foreground/10 ${
                  given ? "bg-cyan-500/20" : ""
                }`}>
                {quick.customEmoji ? (
                  <img
                    src={getAssetUrl(quick.customEmoji.media) || undefined}
                    alt=""
                    loading="lazy"
                    className="h-5 w-5 object-contain"
                  />
                ) : (
                  <span className="text-[17px] leading-none">{quick.label}</span>
                )}
              </button>
            );
          })}
          <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-foreground/15" />
        </>
      )}

      {canReact && (
        <ReactionPicker
          onPick={onAddReaction}
          trigger={
            <button
              type="button"
              title="add reaction"
              aria-label="add reaction"
              className="inline-flex h-7 w-7 items-center justify-center rounded text-foreground/60 transition-colors hover:bg-foreground/10 hover:text-foreground">
              <SmilePlus size={16} />
            </button>
          }
        />
      )}

      {toolbarActions.map((action) => {
        const Icon = action.icon;

        return (
          <button
            key={action.id}
            type="button"
            onClick={action.onSelect}
            title={action.label}
            className={`inline-flex h-7 w-7 items-center justify-center rounded transition-colors ${
              action.destructive
                ? "text-foreground/60 hover:bg-rose-500/20 hover:text-rose-400"
                : "text-foreground/60 hover:bg-foreground/10 hover:text-foreground"
            }`}>
            <Icon size={15} />
          </button>
        );
      })}
    </div>
  );
}
