import { useId, useRef, useState } from "react";
import { Globe, Search, X } from "lucide-react";
import type { IUserFull } from "@refract-chat/sdk";
import { useDisplayName } from "../../hooks/useDisplayName";
import { getUserAddress } from "../../lib/userNames";
import { UserAvatar } from "../UserAvatar";
import { Button } from "../ui/button";

export function CalendarAttendeePicker({
  serverId,
  members,
  selected,
  onChange,
  loading,
  error,
  onRetry,
  disabled,
}: {
  serverId: number;
  members: IUserFull[];
  selected: number[];
  onChange: (ids: number[]) => void;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  disabled: boolean;
}) {
  const id = useId();
  const displayName = useDisplayName();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const name = (member: IUserFull) => displayName(member.id, serverId, member.displayName || member.username);
  const term = query.trim().replace(/^@/, "").toLowerCase();
  const full = selected.length >= 500;
  const choices = members
    .filter(
      (member) => !selected.includes(member.id) && `${name(member)} ${member.username}`.toLowerCase().includes(term),
    )
    .sort((a, b) => name(a).localeCompare(name(b)))
    .slice(0, 20);
  const unavailable = disabled || loading || !!error;
  const showing = open && !unavailable && !full;
  const highlighted = choices[Math.min(active, choices.length - 1)];
  const choose = (member: IUserFull) => {
    if (unavailable || full || selected.includes(member.id)) return;
    onChange([...selected, member.id]);
    setQuery("");
    setActive(0);
    input.current?.focus();
    setOpen(false);
  };

  return (
    <fieldset>
      <legend className="mb-2">Attendees</legend>
      <div
        className="relative"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
        }}>
        <div className="relative">
          <input
            ref={input}
            role="combobox"
            aria-label="Attendees"
            aria-autocomplete="list"
            aria-expanded={showing}
            aria-controls={showing ? `${id}-options` : undefined}
            aria-activedescendant={showing && highlighted ? `${id}-${highlighted.id}` : undefined}
            aria-describedby={`${id}-help`}
            disabled={unavailable || full}
            autoComplete="off"
            placeholder={loading ? "Loading channel members…" : "Search by name or @username"}
            value={query}
            onFocus={() => {
              setOpen(true);
              setActive(0);
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && open) {
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
              } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setOpen(true);
                setActive((index) =>
                  !choices.length
                    ? 0
                    : !open
                      ? event.key === "ArrowDown"
                        ? 0
                        : choices.length - 1
                      : (index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length,
                );
              } else if (event.key === "Enter") {
                // Enter in the lookup chooses a person; it never submits the event form accidentally.
                event.preventDefault();
                if (showing && highlighted) choose(highlighted);
              }
            }}
            className="pr-10 disabled:opacity-50"
          />
          <Search
            size={16}
            aria-hidden="true"
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
        </div>
        {showing && (
          <div className="absolute z-50 mt-1 max-h-48 w-full overflow-y-auto rounded-md border border-border bg-popover text-popover-foreground shadow-lg">
            <ul id={`${id}-options`} role="listbox" aria-label="People with channel access">
              {choices.map((member) => (
                <li
                  key={member.id}
                  id={`${id}-${member.id}`}
                  role="option"
                  aria-label={`@${name(member)}`}
                  aria-selected={highlighted?.id === member.id}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setActive(choices.indexOf(member))}
                  onClick={() => choose(member)}
                  className={`flex cursor-pointer items-center gap-2 px-3 py-2 text-sm ${highlighted?.id === member.id ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"}`}>
                  <UserAvatar user={member} size="sm" />
                  <span className="min-w-0 flex-1 truncate">{name(member)}</span>
                  <span className="max-w-[45%] truncate text-xs text-muted-foreground">@{member.username}</span>
                </li>
              ))}
            </ul>
            {!choices.length && (
              <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
                {term ? "No matching people with access to this channel." : "No more people to add."}
              </p>
            )}
          </div>
        )}
      </div>
      {!loading && !error && selected.length > 0 && (
        <div className="calendar-attendees" aria-label="Selected attendees">
          {members
            .filter((member) => selected.includes(member.id))
            .map((member) => (
              <button
                key={member.id}
                type="button"
                disabled={disabled}
                data-federated={member.instance ? "" : undefined}
                title={`${name(member)} (${getUserAddress(member)})`}
                aria-label={`Remove ${name(member)}${member.instance ? ` (${getUserAddress(member)})` : ""}`}
                onClick={() => onChange(selected.filter((userId) => userId !== member.id))}>
                {member.instance && <Globe size={11} className="shrink-0" aria-hidden="true" />}@{name(member)}
                <X size={12} aria-hidden="true" />
              </button>
            ))}
        </div>
      )}
      {loading && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          Loading people with channel access…
        </p>
      )}
      {error && (
        <div role="alert" className="mt-2 flex items-center justify-between gap-2 text-sm text-destructive">
          <span>{error}</span>
          <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={disabled}>
            Retry members
          </Button>
        </div>
      )}
      <p id={`${id}-help`} className="mt-2 text-xs text-muted-foreground">
        {full
          ? "Up to 500 attendees can be selected."
          : "Choose people who can access this channel. Selected attendees receive reminders according to their settings."}
      </p>
    </fieldset>
  );
}
