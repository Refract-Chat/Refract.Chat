import { IMedia } from "@refract-chat/sdk";

import { cn } from "./ui/utils";
import { getAssetUrl } from "../lib/media";

/**
 * A server's icon, or its initials when it has none - the same stand-in the
 * server list uses. Size it, and the initials' text, with `className`.
 * Decorative either way: the server's name always sits beside it.
 */
export function ServerGlyph({ name, icon, className }: { name: string; icon: IMedia | null; className?: string }) {
  const iconUrl = getAssetUrl(icon);
  if (iconUrl) return <img src={iconUrl} alt="" className={cn("shrink-0 rounded-md object-cover", className)} />;

  const initials = name
    .split(" ")
    .map((word) => word[0])
    .join("")
    .slice(0, 2);
  return (
    <span
      aria-hidden
      className={cn("flex shrink-0 items-center justify-center rounded-md bg-foreground/10 font-semibold", className)}>
      {initials}
    </span>
  );
}
