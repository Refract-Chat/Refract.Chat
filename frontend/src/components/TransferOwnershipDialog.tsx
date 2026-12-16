import { useEffect, useMemo, useState } from "react";
import { Crown, Search } from "lucide-react";
import { toast } from "sonner";

import { isApiErrorResponse } from "@refract-chat/sdk";

import { useDisplayName } from "../hooks/useDisplayName";
import { useServerMemberList } from "../hooks/useServers";
import { useUserLookup } from "../hooks/useUsers";
import { serverActions } from "../lib/serverActions";
import type { ServerRecord } from "../lib/stores/serverStore";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { UserAvatar } from "./UserAvatar";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { cn } from "./ui/utils";
import { HoldToConfirmButton } from "./HoldToConfirmButton";

/**
 * Hand a server to another member. The owner keeps the Admin role, and may
 * leave straight afterwards - the way for an owner to leave without the server
 * going with them.
 */
export function TransferOwnershipDialog({
  server,
  leaveAfterwards: leaveByDefault = false,
  onOpenChange,
}: {
  server: ServerRecord | undefined;
  /** opened from leaving: leave once it is handed over */
  leaveAfterwards?: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const members = useServerMemberList(server?.id);
  const { getUser } = useUserLookup();
  const getDisplayName = useDisplayName();
  const currentUser = useCurrentUser();
  const [filter, setFilter] = useState("");
  const [chosenId, setChosenId] = useState<number | null>(null);
  const [leaveAfterwards, setLeaveAfterwards] = useState(leaveByDefault);
  const [isWorking, setIsWorking] = useState(false);

  useEffect(() => {
    setFilter("");
    setChosenId(null);
    setLeaveAfterwards(leaveByDefault);
  }, [server?.id, leaveByDefault]);

  const candidates = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return members
      .filter((member) => member.userId !== currentUser?.id)
      .filter(
        (member) =>
          !query ||
          getUser(member.userId)?.username.toLowerCase().includes(query) ||
          member.nickname?.toLowerCase().includes(query),
      );
  }, [members, getUser, currentUser?.id, filter]);

  if (!server) return null;

  const chosen = members.find((member) => member.userId === chosenId);

  const chosenUser = chosen ? getUser(chosen.userId) : undefined;

  const confirm = async () => {
    if (!chosen || !chosenUser) return;
    setIsWorking(true);
    const name = getDisplayName(chosen.userId, server.id);
    try {
      await serverActions.transferOwnership(server.id, chosenUser);
      if (leaveAfterwards) {
        await serverActions.leaveServer(server.id);
        toast.success(`${name} owns ${server.name} now, and you left`);
      } else {
        toast.success(`${name} owns ${server.name} now`);
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(isApiErrorResponse(error) && error.message ? error.message : "Couldn't hand the server over.");
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <GlassModal open onOpenChange={(open) => !open && !isWorking && onOpenChange(false)}>
      <GlassModalContent className="sm:max-w-[460px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="flex items-center gap-2 text-foreground">
            <Crown size={18} className="text-yellow-400" /> Transfer ownership of {server.name}
          </GlassModalTitle>
          <GlassModalDescription>
            They get every permission, and only they can delete the server or hand it on again. You keep the Admin role.
          </GlassModalDescription>
        </GlassModalHeader>

        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-foreground/40" />
          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Search members"
            aria-label="Search members"
            className="pl-8"
          />
        </div>

        <div role="listbox" aria-label="New owner" className="max-h-56 space-y-1 overflow-y-auto custom-scrollbar pr-1">
          {candidates.length === 0 ? (
            <p className="py-4 text-center text-sm text-foreground/45">Nobody else is in this server.</p>
          ) : null}
          {candidates.map((member) => (
            <button
              key={member.userId}
              type="button"
              role="option"
              aria-selected={chosenId === member.userId}
              onClick={() => setChosenId(member.userId)}
              className={cn(
                "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors",
                chosenId === member.userId ? "bg-foreground/15" : "hover:bg-foreground/5",
              )}>
              <UserAvatar
                user={getUser(member.userId)}
                size="sm"
                avatarClassName="w-8 h-8 border border-foreground/10"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground">
                  {member.nickname || getUser(member.userId)?.username}
                </span>
                {member.nickname ? (
                  <span className="block truncate text-xs text-foreground/45">{getUser(member.userId)?.username}</span>
                ) : null}
              </span>
            </button>
          ))}
        </div>

        {chosen ? (
          <div className="space-y-2">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground/70">
              <Checkbox checked={leaveAfterwards} onCheckedChange={(next) => setLeaveAfterwards(next === true)} />
              Leave the server afterwards
            </label>
          </div>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={isWorking}>
            Cancel
          </Button>
          <HoldToConfirmButton onConfirm={() => void confirm()} disabled={!chosen || isWorking}>
            {isWorking
              ? "Transferring..."
              : leaveAfterwards
                ? "Hold to transfer and leave"
                : "Hold to transfer ownership"}
          </HoldToConfirmButton>
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}
