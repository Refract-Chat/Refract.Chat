import type { ComponentProps } from "react";
import { cn } from "./utils";

/** Shared menu and modal tabs, styled after the instance configuration tabs. */
export function OptionTabList({ className, onKeyDown, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      role="tablist"
      className={cn("flex flex-wrap gap-1 rounded-lg border border-foreground/10 bg-foreground/5 p-1", className)}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || !(event.target instanceof HTMLElement)) return;
        const current = event.target.closest<HTMLButtonElement>('[role="tab"]');
        if (!current || current.closest('[role="tablist"]') !== event.currentTarget) return;
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')).filter(
          (tab) => !tab.disabled && tab.closest('[role="tablist"]') === event.currentTarget,
        );
        const index = tabs.indexOf(current);
        if (index < 0) return;
        const direction = getComputedStyle(event.currentTarget).direction === "rtl" ? -1 : 1;
        let next: number;
        switch (event.key) {
          case "ArrowRight":
            next = (index + direction + tabs.length) % tabs.length;
            break;
          case "ArrowLeft":
            next = (index - direction + tabs.length) % tabs.length;
            break;
          case "Home":
            next = 0;
            break;
          case "End":
            next = tabs.length - 1;
            break;
          default:
            return;
        }
        event.preventDefault();
        tabs[next].focus();
        tabs[next].click();
      }}
    />
  );
}

export function OptionTab({ selected, className, ...props }: ComponentProps<"button"> & { selected: boolean }) {
  return (
    <button
      type="button"
      {...props}
      role="tab"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      className={cn(
        "flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40",
        selected ? "bg-primary/15 text-primary" : "text-foreground/60 hover:bg-foreground/10 hover:text-foreground",
        className,
      )}
    />
  );
}
