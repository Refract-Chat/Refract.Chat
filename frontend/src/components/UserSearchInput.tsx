import { useId, useState } from "react";
import { displayUserAddress, IUserSimple } from "@refract-chat/sdk";
import { useUserSearch } from "../hooks/useUserSearch";
import { Input } from "./ui/input";
import { UserAvatar } from "./UserAvatar";

export function UserSearchInput({
  id,
  value,
  onChange,
  onSelect,
  disabled = false,
  label = "Search by user ID or username",
  excludeIds = [],
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  onSelect: (user: IUserSimple) => void;
  disabled?: boolean;
  label?: string;
  excludeIds?: number[];
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const { users, loading, error, searchable } = useUserSearch(value, open && !disabled);
  const choices = users.filter((user) => !excludeIds.includes(user.id));
  const showing = open && searchable;
  const choose = (user: IUserSimple) => {
    onSelect(user);
    setOpen(false);
    setActiveIndex(-1);
  };
  return (
    <div
      className="relative min-w-0 flex-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
      }}>
      <Input
        id={id}
        value={value}
        disabled={disabled}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={showing ? listId : undefined}
        aria-activedescendant={showing && choices[activeIndex] ? `${listId}-${choices[activeIndex].id}` : undefined}
        autoComplete="off"
        placeholder="Search by user ID or username"
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActiveIndex(-1);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            setActiveIndex((index) =>
              choices.length ? (index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length : -1,
            );
          }
          if (event.key === "Enter" && showing && choices[activeIndex]) {
            event.preventDefault();
            choose(choices[activeIndex]);
          }
        }}
      />
      {showing && (
        <div className="absolute z-50 mt-1 max-h-60 w-full overflow-y-auto rounded-md border border-border bg-popover text-popover-foreground shadow-lg">
          {loading ? (
            <p className="p-3 text-sm" role="status">
              Searching…
            </p>
          ) : error ? (
            <p className="p-3 text-sm" role="alert">
              {error}
            </p>
          ) : choices.length === 0 ? (
            <p className="p-3 text-sm" role="status">
              No matching users.
            </p>
          ) : null}
          <div id={listId} role="listbox" aria-label={label}>
            {choices.map((user, index) => (
              <div
                key={user.id}
                id={`${listId}-${user.id}`}
                role="option"
                aria-selected={activeIndex === index}
                className={`flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-foreground/10 ${activeIndex === index ? "bg-foreground/10" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(user)}>
                <UserAvatar user={user} size="sm" />
                <span className="min-w-0 flex-1 truncate">{displayUserAddress(user.username)}</span>
                <span className="text-xs text-foreground/50">ID {user.id}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
