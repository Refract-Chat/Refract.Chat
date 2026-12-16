import type { MouseEvent, ButtonHTMLAttributes } from "react";
import { Columns2, X } from "lucide-react";

/** A swipe must never also open the conversation beneath the pointer. */
export function preventToastClickAfterSwipe(event: MouseEvent<HTMLElement>) {
  if (event.currentTarget.closest('[data-sonner-toast][data-swiped="true"]')) {
    event.preventDefault();
    event.stopPropagation();
  }
}

export function ToastDismissButton({ onDismiss }: { onDismiss: () => void }) {
  return (
    <button
      type="button"
      aria-label="Dismiss notification"
      title="Dismiss notification"
      className="absolute right-1.5 top-1.5 z-10 flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-foreground/60 hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onDismiss();
      }}>
      <X size={16} aria-hidden className="pointer-events-none" />
    </button>
  );
}

/**
 * Opens the notification's conversation beside the one on screen, from the
 * corner opposite the X. Only on screens wide enough for two panes, which is
 * also why the card makes room for it from the same width (TOAST_SPLIT_GUTTER).
 */
export function ToastSplitButton({ onOpenSplit }: { onOpenSplit: () => void }) {
  return (
    <button
      type="button"
      aria-label="Open in split view"
      title="Open in split view"
      className="absolute left-1.5 top-1.5 z-10 hidden h-8 w-8 cursor-pointer items-center justify-center rounded-md text-foreground/60 hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:flex"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onOpenSplit();
      }}>
      <Columns2 size={15} aria-hidden className="pointer-events-none" />
    </button>
  );
}

/** what a card's first row is given to stay clear of the split button, mirroring the X's side */
export const TOAST_SPLIT_GUTTER = "md:pl-6";

/** Sonner ignores drags starting on a button; the span supplies its swipe surface. */
export function ToastOpenButton({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...props}>
      <span aria-hidden className="absolute inset-0 rounded-[inherit]" />
      {children}
    </button>
  );
}
