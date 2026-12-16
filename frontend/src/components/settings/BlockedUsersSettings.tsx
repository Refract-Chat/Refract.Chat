import { useEffect, useMemo, useState } from "react";
import { Plus, Search, ShieldOff, X } from "lucide-react";
import { toast } from "sonner";
import { MAX_PEER_TAG_LENGTH, MAX_PEER_TAGS, type IFriendship } from "@refract-chat/sdk";

import { useBlockedUsers } from "../../hooks/useFriends";
import { friendActions } from "../../lib/friendActions";
import { usePeerSettings } from "../../hooks/usePeerSettings";
import { UserAvatar } from "../UserAvatar";
import { ProfileNoteControl } from "../profile/ProfileControls";
import { cn } from "../ui/utils";
import { InfoHint } from "../ui/info-hint";

const TAG_SUGGESTIONS_ID = "blocked-user-tag-suggestions";

/**
 * Everyone you have blocked, with the private tags and note you keep on each.
 *
 * Tags and notes live with your other per-person settings, so they are only
 * ever shown to you, and they stay if you unblock someone.
 */
export function BlockedUsersSettings() {
  const blockedUsers = useBlockedUsers();
  const { peerSettings } = usePeerSettings();
  const [query, setQuery] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);

  // the list is otherwise only fetched by the friends page
  useEffect(() => {
    void friendActions.loadFriendRequests();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tagsOf = (userId: number) => peerSettings[userId]?.tags ?? [];

  // every tag in use on a blocked user, first spelling wins
  const allTags = useMemo(() => {
    const byKey = new Map<string, string>();
    blockedUsers.forEach((block) => {
      if (!block.user) return;
      (peerSettings[block.user.id]?.tags ?? []).forEach((tag) => {
        if (!byKey.has(tag.toLowerCase())) byKey.set(tag.toLowerCase(), tag);
      });
    });
    return [...byKey.values()].sort((a, b) => a.localeCompare(b));
  }, [blockedUsers, peerSettings]);

  // a filter on a tag nobody has any more would hide everyone
  useEffect(() => {
    if (tagFilter && !allTags.some((tag) => tag.toLowerCase() === tagFilter)) setTagFilter(null);
  }, [allTags, tagFilter]);

  const visible = blockedUsers.filter((block) => {
    const user = block.user;
    if (!user) return false;
    const tags = tagsOf(user.id).map((tag) => tag.toLowerCase());
    if (tagFilter && !tags.includes(tagFilter)) return false;

    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return [user.displayName, user.username, peerSettings[user.id]?.note, ...tags].some((text) =>
      text?.toLowerCase().includes(needle),
    );
  });

  if (blockedUsers.length === 0) {
    return (
      <p className="text-sm text-foreground/60">
        You haven't blocked anyone. Blocking someone from their profile or the menu on their name lists them here.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-foreground/40" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by name, tag or note"
          aria-label="Search blocked users"
          className="w-full rounded-md border border-foreground/10 bg-foreground/5 py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-foreground/40 focus:border-ring/50 focus:outline-none"
        />
      </div>

      {allTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by tag">
          {allTags.map((tag) => {
            const active = tagFilter === tag.toLowerCase();
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={active}
                onClick={() => setTagFilter(active ? null : tag.toLowerCase())}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
                  active
                    ? "border-primary bg-primary/20 text-foreground"
                    : "border-foreground/10 text-foreground/70 hover:bg-foreground/10",
                )}>
                {tag}
              </button>
            );
          })}
        </div>
      )}

      <datalist id={TAG_SUGGESTIONS_ID}>
        {allTags.map((tag) => (
          <option key={tag} value={tag} />
        ))}
      </datalist>

      <div className="flex items-center">
        <p className="text-xs font-semibold uppercase tracking-wider text-foreground/40">
          Blocked —{" "}
          {visible.length === blockedUsers.length ? blockedUsers.length : `${visible.length} of ${blockedUsers.length}`}
        </p>
        <InfoHint>
          People you block can't message you and see you as offline. Tags and notes are only visible to you.
        </InfoHint>
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-foreground/60">Nobody you've blocked matches that.</p>
      ) : (
        <ul className="space-y-2">
          {visible.map((block) => (
            <BlockedUserRow key={block.id} block={block} />
          ))}
        </ul>
      )}
    </div>
  );
}

function BlockedUserRow({ block }: { block: IFriendship }) {
  const { unblockUser } = friendActions;
  const [unblocking, setUnblocking] = useState(false);
  const user = block.user;

  const unblock = async () => {
    setUnblocking(true);
    try {
      await unblockUser(user);
    } finally {
      setUnblocking(false);
    }
  };

  const since = new Date(block.updatedAt);

  return (
    <li className="rounded-lg border border-foreground/10 bg-foreground/5 p-3">
      <div className="flex items-center gap-3">
        <UserAvatar user={user} size="md" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{user.displayName || user.username}</p>
          <p className="truncate text-xs text-foreground/50">
            @{user.username}
            {!Number.isNaN(since.getTime()) && ` · blocked ${since.toLocaleDateString()}`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void unblock()}
          disabled={unblocking}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-foreground/10 px-2.5 py-1.5 text-xs text-foreground/80 hover:bg-foreground/10 disabled:opacity-50">
          <ShieldOff size={14} />
          Unblock
        </button>
      </div>

      <div className="mt-3 space-y-2 pl-1">
        <PeerTagsEditor userId={user.id} name={user.displayName || user.username} />
        <ProfileNoteControl userId={user.id} />
      </div>
    </li>
  );
}

/** the private tags on one person: remove with the cross, add with enter or a comma */
function PeerTagsEditor({ userId, name }: { userId: number; name: string }) {
  const { peerSettings, setPeerTags } = usePeerSettings();
  const tags = peerSettings[userId]?.tags ?? [];
  const [draft, setDraft] = useState("");
  const full = tags.length >= MAX_PEER_TAGS;

  const add = () => {
    const tag = draft.trim();
    if (!tag) return;
    setDraft("");
    if (tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) return;
    if (full) {
      toast.error(`A person can have at most ${MAX_PEER_TAGS} tags.`);
      return;
    }
    void setPeerTags(userId, [...tags, tag]);
  };

  const remove = (tag: string) =>
    void setPeerTags(
      userId,
      tags.filter((existing) => existing !== tag),
    );

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Tags</span>
      {tags.map((tag) => (
        <span
          key={tag}
          className="inline-flex items-center gap-1 rounded-full bg-foreground/10 py-0.5 pl-2.5 pr-1 text-xs text-foreground">
          {tag}
          <button
            type="button"
            onClick={() => remove(tag)}
            aria-label={`Remove tag ${tag}`}
            className="rounded-full p-0.5 text-foreground/50 hover:bg-foreground/10 hover:text-foreground">
            <X size={12} />
          </button>
        </span>
      ))}
      {!full && (
        <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-foreground/20 py-0.5 pl-2 pr-2.5 text-xs text-foreground/60 focus-within:border-ring/50">
          <Plus size={12} />
          <input
            value={draft}
            maxLength={MAX_PEER_TAG_LENGTH}
            list={TAG_SUGGESTIONS_ID}
            onChange={(event) => setDraft(event.target.value.replace(/,/g, ""))}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === ",") {
                event.preventDefault();
                add();
              }
            }}
            onBlur={add}
            placeholder="Add tag"
            aria-label={`Add a tag to ${name}`}
            className="w-20 bg-transparent text-foreground placeholder:text-foreground/40 focus:outline-none"
          />
        </span>
      )}
    </div>
  );
}
