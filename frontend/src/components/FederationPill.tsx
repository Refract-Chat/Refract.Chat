import { Globe } from "lucide-react";
import { displayInstanceDomain } from "@refract-chat/sdk";

import { cn } from "./ui/utils";
import "./federation-pill.css";

/** The home instance of a federated account, kept separate from its display name. */
export function FederationPill({
  instance,
  className,
  onClick,
  focusable = true,
  expanded = false,
}: {
  instance?: string | null;
  className?: string;
  onClick?: (instance: string) => void;
  /** A containing user row or card can provide keyboard focus instead. */
  focusable?: boolean;
  /** Always show the instance name instead of revealing it on hover or focus. */
  expanded?: boolean;
}) {
  if (!instance) return null;

  const style = cn(
    "federation-pill inline-flex w-fit max-w-full min-w-0 items-center rounded-full border px-1 py-0.5 text-[11px] font-medium leading-4 text-violet-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60",
    expanded && "federation-pill-expanded",
    className,
  );
  const name = displayInstanceDomain(instance);
  const label = `Federated from ${name}${name === instance ? "" : ` (${instance})`}`;
  const content = (
    <>
      <Globe size={11} className="shrink-0" aria-hidden="true" />
      <span className="federation-pill-label truncate">{name}</span>
    </>
  );

  if (!onClick) {
    return (
      <span className={style} title={label} role="img" aria-label={label} tabIndex={focusable ? 0 : undefined}>
        {content}
      </span>
    );
  }

  return (
    <button
      type="button"
      className={cn(style, "cursor-pointer")}
      title={label}
      aria-label={`Open ${name} in Federation`}
      onClick={(event) => {
        event.stopPropagation();
        onClick(instance);
      }}>
      {content}
    </button>
  );
}
