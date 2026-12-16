import { useState, type DragEvent } from "react";
import { Pin, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { QUICK_REACTION_COUNT, reactionKey, type QuickReaction } from "@refract-chat/sdk";

import { useQuickReactionPins, useQuickReactions } from "../../hooks/useEmojiUsage";
import { getAssetUrl } from "../../lib/media";
import { ConfirmDialog } from "../ConfirmDialog";
import { EMOJI_DRAG_TYPE, EmojiPickerPanel, type EmojiSelection } from "../EmojiPickerPanel";
import { Button } from "../ui/button";
import { cn } from "../ui/utils";
import { InfoHint } from "../ui/info-hint";

/** a pinned emoji dragged out of its slot, to move it or, dropped on the list, to unpin it */
const PINNED_DRAG_TYPE = "application/x-refract-pinned-reaction";

const carries = (event: DragEvent, type: string) => event.dataTransfer.types.includes(type);

const selectionKey = (selection: EmojiSelection) =>
  reactionKey("emoji" in selection ? { emoji: selection.emoji } : { customEmojiId: selection.customEmojiId });

/**
 * The quick reactions on a message's hover toolbar.
 *
 * Emoji dragged from the list onto a slot are pinned there, and pinned emoji
 * always lead the row: the ones used most only fill what is left. Clicking
 * one in the list pins it to the next free slot, for anyone not using a
 * mouse. Clearing the history forgets both, back to the defaults.
 */
export function QuickReactionSettings() {
  const quickReactions = useQuickReactions();
  const { pinned, pin, unpin, reset } = useQuickReactionPins();
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const [listTarget, setListTarget] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);

  const pinNext = (key: string) => {
    if (pinned.includes(key)) return;
    if (pinned.length >= QUICK_REACTION_COUNT) {
      toast.info("All five are pinned. Unpin one first, or drop this one onto a slot to replace it.");
      return;
    }
    pin(key, pinned.length);
  };

  const dropOnSlot = (event: DragEvent, slot: number) => {
    setDropSlot(null);
    const key = event.dataTransfer.getData(PINNED_DRAG_TYPE) || event.dataTransfer.getData(EMOJI_DRAG_TYPE);
    if (!key) return;
    event.preventDefault();
    pin(key, slot);
  };

  const slots: (QuickReaction | null)[] = Array.from(
    { length: QUICK_REACTION_COUNT },
    (_, index) => quickReactions[index] ?? null,
  );

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Quick reactions</h3>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex items-center">
            <h4 className="text-foreground font-medium">Your five reactions</h4>
            <InfoHint>
              These sit on every message's hover toolbar. Drag emoji from the list below onto a slot to pin them there:
              pinned emoji always come first, and the ones you use most fill the slots that are left.
            </InfoHint>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 border-foreground/15 bg-foreground/5 text-foreground hover:bg-foreground/10"
          onClick={() => setConfirmingReset(true)}>
          <RotateCcw size={14} />
          Clear emoji history
        </Button>
      </div>

      <ol aria-label="Quick reactions" className="flex flex-wrap gap-2">
        {slots.map((quick, index) => (
          <li
            key={quick?.key ?? `empty-${index}`}
            data-quick-reaction-slot={index}
            data-drop-over={dropSlot === index ? "true" : undefined}
            onDragOver={(event) => {
              if (!carries(event, EMOJI_DRAG_TYPE) && !carries(event, PINNED_DRAG_TYPE)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = carries(event, PINNED_DRAG_TYPE) ? "move" : "copy";
              setDropSlot(index);
            }}
            onDragLeave={() => setDropSlot((current) => (current === index ? null : current))}
            onDrop={(event) => dropOnSlot(event, index)}
            className={cn(
              "relative flex h-14 w-14 items-center justify-center rounded-lg border transition-colors",
              quick?.pinned ? "border-primary/50 bg-primary/10" : "border-dashed border-foreground/20 bg-foreground/5",
              dropSlot === index && "border-primary bg-primary/20",
            )}>
            {quick && (
              <span
                draggable={quick.pinned}
                onDragStart={(event) => {
                  event.dataTransfer.setData(PINNED_DRAG_TYPE, quick.key);
                  event.dataTransfer.effectAllowed = "move";
                }}
                title={quick.pinned ? `${quick.label}, pinned` : `${quick.label}, from what you use most`}
                className={cn(
                  "flex items-center justify-center",
                  quick.pinned && "cursor-grab active:cursor-grabbing",
                )}>
                {quick.customEmoji ? (
                  <img
                    src={getAssetUrl(quick.customEmoji.media) || undefined}
                    alt={quick.label}
                    className="h-8 w-8 object-contain"
                  />
                ) : (
                  <span className="text-[28px] leading-none">{quick.label}</span>
                )}
              </span>
            )}
            {quick?.pinned && (
              <>
                <Pin
                  aria-hidden="true"
                  size={10}
                  className="absolute left-1 top-1 rotate-45 fill-primary text-primary"
                />
                <button
                  type="button"
                  onClick={() => unpin(quick.key)}
                  aria-label={`Unpin ${quick.label}`}
                  title="Unpin"
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-foreground/20 bg-popover text-foreground/70 transition-colors hover:bg-foreground/20 hover:text-foreground">
                  <X size={11} />
                </button>
              </>
            )}
          </li>
        ))}
      </ol>
      <p className="text-foreground/40 text-xs">
        {pinned.length === 0
          ? "Nothing pinned yet: the row is your most used emoji, then the defaults."
          : `${pinned.length} of ${QUICK_REACTION_COUNT} pinned. Drag a pinned one to another slot to move it, or back onto the list to unpin it.`}
      </p>

      <div
        onDragOver={(event) => {
          if (!carries(event, PINNED_DRAG_TYPE)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setListTarget(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setListTarget(false);
        }}
        onDrop={(event) => {
          setListTarget(false);
          const key = event.dataTransfer.getData(PINNED_DRAG_TYPE);
          if (!key) return;
          event.preventDefault();
          unpin(key);
        }}
        className={cn(
          "overflow-hidden rounded-lg border border-foreground/10 bg-popover/60 transition-colors",
          listTarget && "border-primary/60",
        )}>
        <EmojiPickerPanel
          autoFocus={false}
          draggable
          searchPlaceholder="search · drag onto a slot, or click to pin"
          closeOnSelect={false}
          onSelect={(selection) => pinNext(selectionKey(selection))}
        />
      </div>

      <ConfirmDialog
        open={confirmingReset}
        onOpenChange={setConfirmingReset}
        title="Clear emoji history?"
        description="Every emoji you've used is forgotten, and anything you pinned is unpinned. Your quick reactions go back to happy, sad, laughing, thumbs up and a heart."
        confirmText="Clear history"
        onConfirm={() => {
          reset();
          toast.success("Emoji history cleared");
        }}
      />
    </div>
  );
}
