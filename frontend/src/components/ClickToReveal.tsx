import { useState, type ReactNode } from "react";
import { ChevronRight, EyeOff } from "lucide-react";

import { cn } from "./ui/utils";

interface ClickToRevealProps {
  /** what is hidden and why, e.g. "Hidden: sent by a banned member" */
  label: string;
  children: ReactNode;
  /** a quieter second line, such as when it was hidden */
  detail?: string;
  /** shown already, for someone who chose to see everything */
  defaultRevealed?: boolean;
  className?: string;
}

/**
 * Content kept out of sight until someone asks to see it: one click reveals
 * it, and a second hides it again. Each instance remembers only its own state,
 * so revealing one hidden message does not reveal the rest.
 *
 * Deliberately generic - hidden messages today, and anything else that should
 * be there but not in the way: blocked users' messages, spoilers, sensitive
 * attachments.
 */
export function ClickToReveal({ label, children, detail, defaultRevealed = false, className }: ClickToRevealProps) {
  const [revealed, setRevealed] = useState(defaultRevealed);

  if (revealed) {
    return (
      <div className={cn("min-w-0", className)}>
        {children}
        <button
          type="button"
          onClick={() => setRevealed(false)}
          className="mt-1 inline-flex items-center gap-1 text-[11px] text-white/40 hover:text-white/70">
          <EyeOff size={11} /> Hide again
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setRevealed(true)}
      aria-expanded={false}
      className={cn(
        "group/reveal inline-flex max-w-full items-center gap-2 rounded-md border border-dashed border-white/15 bg-white/5 px-2.5 py-1.5 text-left text-xs text-white/50 transition-colors hover:border-white/30 hover:text-white/80",
        className,
      )}>
      <EyeOff size={13} className="shrink-0" />
      <span className="min-w-0">
        <span className="block truncate">{label}</span>
        {detail ? <span className="block truncate text-[11px] text-white/35">{detail}</span> : null}
      </span>
      <span className="ml-1 inline-flex shrink-0 items-center gap-0.5 font-medium text-white/60 group-hover/reveal:text-white">
        Show <ChevronRight size={12} />
      </span>
    </button>
  );
}
