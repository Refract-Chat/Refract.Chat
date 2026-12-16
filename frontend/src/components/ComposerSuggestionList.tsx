import { useEffect, useRef, type ReactNode } from "react";

/** The id of one row, for the composer's `aria-activedescendant`. */
export const suggestionOptionId = (listId: string, index: number) => `${listId}-option-${index}`;

interface ComposerSuggestionListProps<T> {
  /** the listbox's id, which the composer points at with `aria-controls` */
  id: string;
  /** the listbox's accessible name */
  label: string;
  title: ReactNode;
  items: T[];
  activeIndex: number;
  getKey: (item: T) => string | number;
  /** each row's accessible name */
  getOptionLabel: (item: T) => string;
  renderItem: (item: T, active: boolean) => ReactNode;
  onPick: (item: T) => void;
  onHoverIndex: (index: number) => void;
}

/**
 * The list above the composer for a `/command`, `@mention` or `:emoji`.
 *
 * It sits over the composer rather than in a popover so it never takes focus:
 * the composer keeps the caret, and its arrow keys, tab, enter and escape
 * drive the list.
 */
export function ComposerSuggestionList<T>({
  id,
  label,
  title,
  items,
  activeIndex,
  getKey,
  getOptionLabel,
  renderItem,
  onPick,
  onHoverIndex,
}: ComposerSuggestionListProps<T>) {
  const list = useRef<HTMLDivElement>(null);

  // keep the highlighted row in view when arrowing past the visible window
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  if (items.length === 0) return null;

  return (
    <div className="absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-xl border border-foreground/20 bg-popover/95 shadow-2xl glass-menu">
      <div className="border-b border-foreground/10 px-3 py-1.5 text-[11px] uppercase tracking-wide text-foreground/50">
        {title}
      </div>

      <div
        ref={list}
        id={id}
        role="listbox"
        aria-label={label}
        className="custom-scrollbar max-h-56 overflow-y-auto p-1">
        {items.map((item, index) => {
          const active = index === activeIndex;
          return (
            <div
              key={getKey(item)}
              id={suggestionOptionId(id, index)}
              role="option"
              aria-label={getOptionLabel(item)}
              aria-selected={active}
              // mousedown rather than click, so the composer never loses focus
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(item);
              }}
              // only a pointer that actually moves takes the highlight: a list
              // opening under a resting one must keep its first row for enter
              onMouseMove={() => {
                if (!active) onHoverIndex(index);
              }}
              className={`flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm transition-colors ${
                active ? "bg-foreground/15" : "hover:bg-foreground/5"
              }`}>
              {renderItem(item, active)}
            </div>
          );
        })}
      </div>

      <div className="border-t border-foreground/10 px-3 py-1.5 text-[11px] text-foreground/40">
        ↑↓ to choose · tab or enter to insert · esc to dismiss
      </div>
    </div>
  );
}
