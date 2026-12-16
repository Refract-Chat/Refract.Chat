import * as React from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Lock, Search } from "lucide-react";

import { cn } from "./utils";

export interface SlushBucketItem {
  id: number;
  label: string;
  /** a second, quieter line */
  description?: string;
  /** shown before the label: an avatar, a colour dot */
  leading?: React.ReactNode;
  /** cannot be moved in either direction; `lockedReason` says why */
  locked?: boolean;
  lockedReason?: string;
}

interface SlushBucketProps {
  items: SlushBucketItem[];
  /** ids currently on the selected side */
  value: number[];
  onChange: (ids: number[]) => void;
  availableLabel: string;
  selectedLabel: string;
  /** shown in an empty list */
  emptyAvailable?: string;
  emptySelected?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Two lists side by side: what could be chosen, and what is. Pick items on
 * either side and move them across with the buttons in between, or
 * double-click an item to move it straight away. Each side filters on its own.
 *
 * The component only reports the new selection; saving it is up to the parent,
 * so changes can be reviewed before they apply.
 */
export function SlushBucket({
  items,
  value,
  onChange,
  availableLabel,
  selectedLabel,
  emptyAvailable = "Nothing left to add",
  emptySelected = "Nothing chosen yet",
  disabled = false,
  className,
}: SlushBucketProps) {
  const selectedIds = React.useMemo(() => new Set(value), [value]);
  const [highlighted, setHighlighted] = React.useState<Set<number>>(new Set());
  const [availableFilter, setAvailableFilter] = React.useState("");
  const [selectedFilter, setSelectedFilter] = React.useState("");

  // forget highlights for items that moved or vanished
  React.useEffect(() => {
    setHighlighted((prev) => {
      const ids = new Set(items.map((item) => item.id));
      const next = new Set(Array.from(prev).filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);

  const matches = (item: SlushBucketItem, filter: string) => {
    const query = filter.trim().toLowerCase();
    if (!query) return true;
    return item.label.toLowerCase().includes(query) || !!item.description?.toLowerCase().includes(query);
  };

  const available = items.filter((item) => !selectedIds.has(item.id) && matches(item, availableFilter));
  const selected = items.filter((item) => selectedIds.has(item.id) && matches(item, selectedFilter));

  const movable = (list: SlushBucketItem[]) => list.filter((item) => !item.locked);
  const highlightedIn = (list: SlushBucketItem[]) => movable(list).filter((item) => highlighted.has(item.id));

  const add = (toAdd: SlushBucketItem[]) => {
    if (disabled || toAdd.length === 0) return;
    onChange([...value, ...toAdd.map((item) => item.id).filter((id) => !selectedIds.has(id))]);
    setHighlighted((prev) => new Set(Array.from(prev).filter((id) => !toAdd.some((item) => item.id === id))));
  };

  const remove = (toRemove: SlushBucketItem[]) => {
    if (disabled || toRemove.length === 0) return;
    const removing = new Set(toRemove.map((item) => item.id));
    onChange(value.filter((id) => !removing.has(id)));
    setHighlighted((prev) => new Set(Array.from(prev).filter((id) => !removing.has(id))));
  };

  const toggleHighlight = (item: SlushBucketItem) => {
    if (disabled || item.locked) return;
    setHighlighted((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };

  const moveButtonClass =
    "h-8 w-8 inline-flex items-center justify-center rounded-md border border-foreground/10 bg-foreground/5 text-foreground/70 transition-colors hover:bg-foreground/10 hover:text-foreground disabled:opacity-30 disabled:pointer-events-none";

  return (
    <div className={cn("flex flex-col sm:flex-row gap-3 items-stretch", disabled && "opacity-60", className)}>
      <BucketList
        label={availableLabel}
        total={items.length - value.length}
        items={available}
        filter={availableFilter}
        onFilterChange={setAvailableFilter}
        highlighted={highlighted}
        onToggle={toggleHighlight}
        onActivate={(item) => add([item])}
        emptyText={availableFilter ? "No matches" : emptyAvailable}
        disabled={disabled}
      />

      <div className="flex sm:flex-col items-center justify-center gap-2" role="group" aria-label="Move items">
        <button
          type="button"
          className={moveButtonClass}
          onClick={() => add(highlightedIn(available))}
          disabled={disabled || highlightedIn(available).length === 0}
          title="Add the picked items"
          aria-label={`Add picked to ${selectedLabel}`}>
          <ChevronRight size={16} className="rotate-90 sm:rotate-0" />
        </button>
        <button
          type="button"
          className={moveButtonClass}
          onClick={() => add(movable(available))}
          disabled={disabled || movable(available).length === 0}
          title="Add everything listed"
          aria-label={`Add all listed to ${selectedLabel}`}>
          <ChevronsRight size={16} className="rotate-90 sm:rotate-0" />
        </button>
        <button
          type="button"
          className={moveButtonClass}
          onClick={() => remove(highlightedIn(selected))}
          disabled={disabled || highlightedIn(selected).length === 0}
          title="Remove the picked items"
          aria-label={`Remove picked from ${selectedLabel}`}>
          <ChevronLeft size={16} className="rotate-90 sm:rotate-0" />
        </button>
        <button
          type="button"
          className={moveButtonClass}
          onClick={() => remove(movable(selected))}
          disabled={disabled || movable(selected).length === 0}
          title="Remove everything listed"
          aria-label={`Remove all listed from ${selectedLabel}`}>
          <ChevronsLeft size={16} className="rotate-90 sm:rotate-0" />
        </button>
      </div>

      <BucketList
        label={selectedLabel}
        total={value.length}
        items={selected}
        filter={selectedFilter}
        onFilterChange={setSelectedFilter}
        highlighted={highlighted}
        onToggle={toggleHighlight}
        onActivate={(item) => remove([item])}
        emptyText={selectedFilter ? "No matches" : emptySelected}
        disabled={disabled}
      />
    </div>
  );
}

function BucketList({
  label,
  total,
  items,
  filter,
  onFilterChange,
  highlighted,
  onToggle,
  onActivate,
  emptyText,
  disabled,
}: {
  label: string;
  total: number;
  items: SlushBucketItem[];
  filter: string;
  onFilterChange: (filter: string) => void;
  highlighted: Set<number>;
  onToggle: (item: SlushBucketItem) => void;
  onActivate: (item: SlushBucketItem) => void;
  emptyText: string;
  disabled: boolean;
}) {
  const listId = React.useId();

  return (
    <div className="flex-1 min-w-0 flex flex-col rounded-lg border border-foreground/10 bg-foreground/5 overflow-hidden">
      <div className="flex items-center justify-between px-3 pt-2.5 pb-1.5">
        <span id={listId} className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
          {label}
        </span>
        <span className="text-xs text-foreground/40 tabular-nums">{total}</span>
      </div>
      <div className="px-2 pb-2">
        <div className="relative">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-foreground/40" />
          <input
            value={filter}
            onChange={(event) => onFilterChange(event.target.value)}
            placeholder="Filter"
            aria-label={`Filter ${label}`}
            disabled={disabled}
            className="w-full h-8 rounded-md bg-background/40 border border-foreground/10 pl-8 pr-2 text-sm text-foreground placeholder:text-foreground/30 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
          />
        </div>
      </div>
      <div
        role="listbox"
        aria-labelledby={listId}
        aria-multiselectable="true"
        className="h-56 overflow-y-auto custom-scrollbar px-1.5 pb-1.5 space-y-0.5">
        {items.length === 0 ? (
          <p className="text-xs text-foreground/40 text-center py-6 px-2">{emptyText}</p>
        ) : (
          items.map((item) => {
            const isHighlighted = highlighted.has(item.id);
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isHighlighted}
                aria-disabled={item.locked || disabled}
                title={item.locked ? item.lockedReason : "Double-click to move"}
                onClick={() => onToggle(item)}
                onDoubleClick={() => !item.locked && !disabled && onActivate(item)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !item.locked && !disabled) {
                    event.preventDefault();
                    onActivate(item);
                  }
                }}
                className={cn(
                  "w-full flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors select-none",
                  isHighlighted
                    ? "bg-indigo-500/25 text-foreground ring-1 ring-indigo-500/50"
                    : "text-foreground/85 hover:bg-foreground/10",
                  (item.locked || disabled) && "cursor-not-allowed",
                  item.locked && "opacity-60",
                )}>
                {item.leading}
                <span className="flex-1 min-w-0">
                  <span className="block truncate">{item.label}</span>
                  {item.description ? (
                    <span className="block truncate text-xs text-foreground/45">{item.description}</span>
                  ) : null}
                </span>
                {item.locked ? <Lock size={12} className="shrink-0 text-foreground/40" aria-hidden /> : null}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
