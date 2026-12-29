import { Smile } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { EmojiPickerPanel, type EmojiSelection } from "../EmojiPickerPanel";

interface EmojiPickerButtonProps {
  /** the emoji as message text, and what was picked */
  onEmojiClick: (emoji: string, selection: EmojiSelection) => void;
  /** runs just after a pick that closed the picker, to hand focus back to the composer */
  onAfterPick?: () => void;
  disabled?: boolean;
  currentEmoji?: ReactNode;
}

/**
 * Composer emoji button.
 *
 * Uses the shared picker so the composer and the reaction toolbar offer the
 * same set, and a Popover so the panel flips instead of running off screen -
 * the previous version was anchored to a 20px box with no collision handling.
 *
 * A pick closes it and puts the caret back in the composer; shift-click keeps
 * it open to add several.
 */
export function EmojiPickerButton({
  onEmojiClick,
  onAfterPick,
  disabled = false,
  currentEmoji,
}: EmojiPickerButtonProps) {
  const [open, setOpen] = useState(false);
  const pickedRef = useRef(false);

  const handleSelect = (selection: EmojiSelection, keepOpen: boolean) => {
    // a custom emoji is inserted as `:name:`, which the renderer turns back
    // into the image - so the text stays readable anywhere it is quoted
    onEmojiClick("emoji" in selection ? selection.emoji : `:${selection.name}:`, selection);
    if (keepOpen) return;
    pickedRef.current = true;
    // a frame lets the composer render the emoji, so the caret can go after it
    requestAnimationFrame(() => onAfterPick?.());
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className="message-input-emoji inline-flex h-5 w-5 shrink-0 items-center justify-center text-base leading-none text-foreground/70 transition-colors hover:text-foreground disabled:cursor-not-allowed"
          title="add emoji">
          {currentEmoji || <Smile size={20} />}
        </button>
      </PopoverTrigger>

      <PopoverContent
        className="w-80 overflow-hidden border-foreground/20 bg-popover/95 p-0"
        align="end"
        side="top"
        sideOffset={8}
        collisionPadding={12}
        onCloseAutoFocus={(event) => {
          // after a pick the composer already has focus; leave it there
          if (!pickedRef.current) return;
          pickedRef.current = false;
          event.preventDefault();
        }}>
        <EmojiPickerPanel onSelect={handleSelect} onRequestClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
