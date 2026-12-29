import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Search } from "lucide-react";

import { displayUserAddress, api, describeServerInviteError, IUserFull } from "@refract-chat/sdk";

import { useServerMemberList } from "../hooks/useServers";
import { serverSiteUrl } from "../lib/invites";
import type { ServerRecord } from "../lib/stores/serverStore";
import { InviteLinkCreator } from "./invites/InviteLinkCreator";
import { UserAvatar } from "./UserAvatar";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { useFriends } from "../hooks/useFriends";

type FriendState = { status: "sending" } | { status: "sent" } | { status: "failed"; reason: string };

/** Invite people to a server: friends are sent an invite link in a direct message, and anyone else is given one. */
export function InvitePeopleDialog({
  server,
  onOpenChange,
}: {
  server: ServerRecord | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  const friends = useFriends();
  const [filter, setFilter] = useState("");
  const [states, setStates] = useState<Record<number, FriendState>>({});

  // every opening starts clean
  useEffect(() => {
    if (!server) return;
    setFilter("");
    setStates({});
  }, [server?.id]);

  const members = useServerMemberList(server?.id);
  const memberIds = useMemo(() => new Set(members.map((member) => member.userId)), [members]);

  const people = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return friends
      .map((friendship) => friendship.user as IUserFull)
      .filter((user) => !!user && (!query || user.username.toLowerCase().includes(query)))
      .sort(
        (a, b) => Number(memberIds.has(a.id)) - Number(memberIds.has(b.id)) || a.username.localeCompare(b.username),
      );
  }, [friends, filter, memberIds]);

  if (!server) return null;

  const invite = async (user: IUserFull) => {
    setStates((current) => ({ ...current, [user.id]: { status: "sending" } }));
    try {
      await api.server.sendInvite(server.id, user.guid, serverSiteUrl(server.instance));
      setStates((current) => ({ ...current, [user.id]: { status: "sent" } }));
    } catch (error) {
      const reason = describeServerInviteError(error, server.name);
      setStates((current) => ({ ...current, [user.id]: { status: "failed", reason } }));
    }
  };

  return (
    <GlassModal open onOpenChange={onOpenChange}>
      {/* one column no wider than the dialog: by default a grid column grows to fit its longest unbroken line */}
      <GlassModalContent className="grid-cols-[minmax(0,1fr)] sm:max-w-[480px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          {/* a long server name wraps short of the close button, and breaks if it is one unbroken word */}
          <GlassModalTitle className="pr-6 break-words text-foreground">Invite people to {server.name}</GlassModalTitle>
          <GlassModalDescription>
            Friends get an invite in your messages, for them alone and good for 7 days.
          </GlassModalDescription>
        </GlassModalHeader>

        <div className="space-y-3">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-foreground/40" />
            <Input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Search your friends"
              aria-label="Search your friends"
              className="pl-8"
            />
          </div>

          <div className="max-h-72 space-y-1 overflow-y-auto custom-scrollbar pr-1">
            {people.length === 0 ? (
              <p className="py-6 text-center text-sm text-foreground/45">
                {friends.length === 0 ? "You have no friends to invite yet." : "No friends match that search."}
              </p>
            ) : null}
            {people.map((user) => {
              const state = states[user.id];
              const isMember = memberIds.has(user.id);
              return (
                <div key={user.id} className="rounded-md px-2 py-1.5 hover:bg-foreground/5">
                  <div className="flex items-center gap-3">
                    <UserAvatar
                      user={user}
                      size="sm"
                      className="shrink-0"
                      avatarClassName="w-8 h-8 border border-foreground/10"
                    />
                    <div className="min-w-0 flex-1 truncate text-sm text-foreground">
                      {displayUserAddress(user.username)}
                    </div>
                    {isMember ? (
                      <span className="shrink-0 text-xs text-foreground/45">Already a member</span>
                    ) : state?.status === "sent" ? (
                      <span className="flex shrink-0 items-center gap-1 text-xs text-emerald-400">
                        <Check size={13} /> Invited
                      </span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={state?.status === "sending"}
                        onClick={() => void invite(user)}
                        className="h-7 shrink-0 text-xs">
                        {state?.status === "sending" ? <Loader2 size={13} className="animate-spin" /> : "Invite"}
                      </Button>
                    )}
                  </div>
                  {/* under the name, on lines of its own: a reason is read in full, however long the names in it */}
                  {state?.status === "failed" ? (
                    <p className="mt-0.5 pl-11 text-xs break-words text-red-400">{state.reason}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        <div className="h-px bg-foreground/10" />

        <section className="space-y-2">
          <h4 className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Or share an invite link</h4>
          <InviteLinkCreator serverId={server.id} />
        </section>
      </GlassModalContent>
    </GlassModal>
  );
}
