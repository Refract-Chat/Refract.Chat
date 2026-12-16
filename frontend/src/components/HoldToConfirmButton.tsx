import { useEffect, useRef, useState, type ReactNode } from "react";

import { explode } from "../lib/explosion";
import { Button } from "./ui/button";
import { cn } from "./ui/utils";

interface HoldToConfirmButtonProps {
  /** runs once the button has been held for the whole of `holdMs` */
  onConfirm: () => void;
  children: ReactNode;
  disabled?: boolean;
  holdMs?: number;
  className?: string;
}

/**
 * A destructive button that has to be held down - with the pointer, or Space
 * or Enter - rather than clicked. Letting go early starts over. When it fills
 * up, it blows up.
 */
export function HoldToConfirmButton({
  onConfirm,
  children,
  disabled,
  holdMs = 5000,
  className,
}: HoldToConfirmButtonProps) {
  const button = useRef<HTMLButtonElement>(null);
  const frame = useRef<number | null>(null);
  const startedAt = useRef<number | null>(null);
  const [progress, setProgress] = useState(0);
  // the hold runs across renders; confirm with what the caller has now, not at the press
  const confirm = useRef(onConfirm);
  confirm.current = onConfirm;

  const stop = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    startedAt.current = null;
    setProgress(0);
  };

  useEffect(() => stop, []);
  useEffect(() => {
    if (disabled) stop();
  }, [disabled]);

  const tick = (now: number) => {
    if (startedAt.current === null) return;
    const next = Math.min(1, (now - startedAt.current) / holdMs);
    setProgress(next);
    if (next < 1) {
      frame.current = requestAnimationFrame(tick);
      return;
    }
    frame.current = null;
    startedAt.current = null;
    const rect = button.current?.getBoundingClientRect();
    if (rect) explode(rect.left + rect.width / 2, rect.top + rect.height / 2);
    confirm.current();
  };

  const start = () => {
    if (disabled || startedAt.current !== null) return;
    startedAt.current = performance.now();
    frame.current = requestAnimationFrame(tick);
  };

  const seconds = Math.ceil((holdMs / 1000) * (1 - progress));
  const holding = progress > 0 && progress < 1;

  return (
    <Button
      ref={button}
      type="button"
      variant="destructive"
      disabled={disabled}
      title={`Press and hold for ${holdMs / 1000} seconds`}
      style={{
        // shudders harder the closer it gets
        transform:
          holding && progress > 0.5
            ? `translate(${(Math.random() - 0.5) * progress * 5}px, ${(Math.random() - 0.5) * progress * 3}px)`
            : undefined,
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // keep the hold even when the shaking button slips out from under the pointer
        event.currentTarget.setPointerCapture(event.pointerId);
        start();
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={(event) => {
        if ((event.key === " " || event.key === "Enter") && !event.repeat) {
          event.preventDefault();
          start();
        }
      }}
      onKeyUp={(event) => {
        if (event.key === " " || event.key === "Enter") stop();
      }}
      onBlur={stop}
      // a long press on a touch screen would otherwise open the context menu
      onContextMenu={(event) => event.preventDefault()}
      className={cn("relative select-none overflow-hidden touch-none", className)}>
      <span aria-hidden className="absolute inset-y-0 left-0 bg-white/30" style={{ width: `${progress * 100}%` }} />
      {/* both labels share one cell, so the button is as wide as the longer and doesn't change size mid-hold */}
      <span className="relative grid">
        <span className={cn("col-start-1 row-start-1", holding && "invisible")}>{children}</span>
        <span aria-hidden={!holding} className={cn("col-start-1 row-start-1 tabular-nums", !holding && "invisible")}>
          Keep holding... {seconds}
        </span>
      </span>
    </Button>
  );
}
