import { cn } from "./utils";

/** A row of buttons of which one is chosen, for a value rather than a page (that is OptionTabList). */
export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  disabled,
  className,
}: {
  label: string;
  options: { value: T; label: string; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "inline-flex flex-wrap gap-0.5 rounded-lg border border-foreground/10 bg-foreground/5 p-0.5",
        className,
      )}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.title}
          aria-pressed={option.value === value}
          disabled={disabled}
          onClick={() => option.value !== value && onChange(option.value)}
          className={cn(
            "rounded-md px-2.5 py-1 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
            option.value === value
              ? "bg-primary/15 text-primary"
              : "text-foreground/60 hover:bg-foreground/10 hover:text-foreground",
          )}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
