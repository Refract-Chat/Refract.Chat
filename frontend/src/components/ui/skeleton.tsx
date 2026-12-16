import { cn } from "./utils";

/** Where content will be once it has loaded, shaped by `className`. Hidden from screen readers: wrap a set of them
 * in a `role="status"` with a short sr-only label. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-foreground/[0.07] motion-reduce:animate-none", className)}
    />
  );
}
