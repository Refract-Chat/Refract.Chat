import { displayUserAddress } from "@refract-chat/sdk";
import { useId, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import type { IUserFull } from "@refract-chat/sdk";

import { useUserLookup } from "../hooks/useUsers";
import { UserAvatar } from "./UserAvatar";
import { useFriends } from "../hooks/useFriends";

interface FriendPickerProps {
  /** what the field is called, as an email's "To" */
  label: string;
  selected: number[];
  onChange: (userIds: number[]) => void;
  /** people already in the conversation, who are not offered */
  excludeIds?: number[];
  /** the most that can be chosen */
  max?: number;
  autoFocus?: boolean;
}

/**
 * Friends chosen one by one into a list of chips, as addresses go into an
 * email: type to narrow the list, Enter or a click to add, Backspace in the
 * empty box to take the last one off.
 */
export function FriendPicker({ label, selected, onChange, excludeIds = [], max, autoFocus }: FriendPickerProps) {
  const friends = useFriends();
  const { getUser } = useUserLookup();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const optionId = (userId: number) => `${listId}-${userId}`;

  const people = useMemo(
    () =>
      friends
        .map((friendship) => friendship.user as IUserFull)
        .filter((user) => !!user)
        .sort((a, b) => (a.displayName || a.username).localeCompare(b.displayName || b.username)),
    [friends],
  );
  const name = (user: IUserFull) => user.displayName || user.username;
  const full = max !== undefined && selected.length >= max;
  const term = query.trim().toLowerCase();
  const matches = full
    ? []
    : people.filter(
        (user) =>
          !selected.includes(user.id) &&
          !excludeIds.includes(user.id) &&
          (!term || user.username.toLowerCase().includes(term) || name(user).toLowerCase().includes(term)),
      );
  const highlighted = matches[Math.min(active, matches.length - 1)];

  const add = (userId: number) => {
    if (full || selected.includes(userId)) return;
    onChange([...selected, userId]);
    setQuery("");
    setActive(0);
    input.current?.focus();
  };
  const remove = (userId: number) => {
    onChange(selected.filter((id) => id !== userId));
    input.current?.focus();
  };

  return (
    <div className="space-y-2">
      <div
        className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-foreground/15 bg-foreground/5 px-2 py-1.5 focus-within:border-[var(--primary)]"
        onClick={() => input.current?.focus()}>
        <span className="pl-1 pr-1 text-sm text-foreground/50" aria-hidden>
          {label}
        </span>
        {selected.map((userId) => {
          const user = (getUser(userId) ?? people.find((person) => person.id === userId)) as IUserFull | undefined;
          const shown = user ? name(user) : `User ${userId}`;
          return (
            <span
              key={userId}
              data-picked-user={userId}
              className="inline-flex max-w-full items-center gap-1 rounded-full bg-foreground/10 py-0.5 pl-0.5 pr-1 text-sm text-foreground">
              <UserAvatar
                userId={userId}
                name={shown}
                size="sm"
                avatarClassName="h-5 w-5"
                fallbackClassName="text-[9px]"
              />
              <span className="truncate">{shown}</span>
              <button
                type="button"
                aria-label={`Remove ${shown}`}
                onClick={(event) => {
                  event.stopPropagation();
                  remove(userId);
                }}
                className="rounded-full p-0.5 text-foreground/60 hover:bg-foreground/15 hover:text-foreground">
                <X size={12} />
              </button>
            </span>
          );
        })}
        <input
          ref={input}
          role="combobox"
          aria-label={label}
          aria-expanded={matches.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={highlighted ? optionId(highlighted.id) : undefined}
          autoFocus={autoFocus}
          value={query}
          disabled={full && selected.length === 0}
          placeholder={selected.length ? "" : "Type a friend's name"}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (!matches.length) return;
              setActive((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
            } else if (event.key === "Enter" && highlighted && (term || selected.length === 0)) {
              // adds the person being looked for; with nobody typed it is the form's, once someone is chosen
              event.preventDefault();
              add(highlighted.id);
            } else if (event.key === "Backspace" && !query && selected.length) {
              onChange(selected.slice(0, -1));
            }
          }}
          className="min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-sm text-foreground outline-none placeholder:text-foreground/35"
        />
      </div>
      <ul
        id={listId}
        role="listbox"
        aria-label={`Friends to add to ${label.toLowerCase()}`}
        className="custom-scrollbar max-h-56 space-y-0.5 overflow-y-auto">
        {matches.map((user) => (
          <li
            key={user.id}
            id={optionId(user.id)}
            role="option"
            aria-label={name(user)}
            aria-selected={user === highlighted}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => add(user.id)}
            className={`flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm ${
              user === highlighted ? "bg-foreground/10 text-foreground" : "text-foreground/80 hover:bg-foreground/5"
            }`}>
            <UserAvatar user={user} size="sm" showStatus={!!user.activeStatus} avatarClassName="h-7 w-7" />
            <span className="min-w-0 flex-1 truncate">{name(user)}</span>
            {user.displayName && user.displayName !== user.username && (
              <span className="truncate text-xs text-foreground/45">{displayUserAddress(user.username)}</span>
            )}
          </li>
        ))}
      </ul>
      {matches.length === 0 && (
        <p className="px-2 py-3 text-center text-sm text-foreground/45" role="status">
          {full
            ? `That's as many people as a group can hold.`
            : people.length === 0
              ? "Add friends first: conversations start with friends."
              : term
                ? "No friends match that name."
                : "No more friends to add."}
        </p>
      )}
    </div>
  );
}
