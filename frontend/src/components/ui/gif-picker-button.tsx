import { useRef, useState } from "react";
import type { GifProvider, IGifResult } from "@refract-chat/sdk";

import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { GifPickerPanel } from "../GifPickerPanel";

interface GifPickerButtonProps {
  /** the providers the instance offers, in order */
  providers: GifProvider[];
  onGifSelect: (gif: IGifResult) => void;
  /** runs just after a pick, to hand focus back to the composer */
  onAfterPick?: () => void;
  disabled?: boolean;
}

/**
 * Composer GIF button, beside the emoji one.
 *
 * Closes on a pick, unlike the emoji picker: a message rarely wants two GIFs,
 * and the composer should get the caret back so the text around it can be
 * typed straight away.
 */
export function GifPickerButton({ providers, onGifSelect, onAfterPick, disabled = false }: GifPickerButtonProps) {
  const [open, setOpen] = useState(false);
  const pickedRef = useRef(false);

  const handleSelect = (gif: IGifResult) => {
    pickedRef.current = true;
    onGifSelect(gif);
    setOpen(false);
    // straight away rather than once the close animation ends, or whatever is
    // typed in the meantime goes nowhere. a frame lets the composer render the
    // GIF first, so the caret can be put after it
    requestAnimationFrame(() => onAfterPick?.());
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label="add GIF"
          title="add GIF"
          className="message-input-icon inline-flex h-5 shrink-0 items-center justify-center leading-none text-foreground/70 transition-colors hover:text-foreground disabled:cursor-not-allowed">
          <span className="rounded-[4px] border-[1.5px] border-current px-[3px] text-[9px] font-extrabold leading-[11px] tracking-tight">
            GIF
          </span>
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
        <GifPickerPanel providers={providers} onSelect={handleSelect} />
      </PopoverContent>
    </Popover>
  );
}
