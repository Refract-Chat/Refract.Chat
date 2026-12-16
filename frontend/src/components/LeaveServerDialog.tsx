import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";

import { isApiErrorResponse } from "@refract-chat/sdk";

import { useCurrentUser } from "../hooks/useCurrentUser";
import { useServerMemberList } from "../hooks/useServers";
import { serverActions } from "../lib/serverActions";
import type { ServerRecord } from "../lib/stores/serverStore";
import { openServerAction } from "./ServerActionDialogs";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { Button } from "./ui/button";
import { HoldToConfirmButton } from "./HoldToConfirmButton";
import { useServerLayout } from "../hooks/useChannels";

/**
 * Leave a server. A server has one owner, and they cannot leave it: for them
 * leaving means deleting it, for everyone, with everything in it. That is
 * spelled out, and the button has to be held down, before it happens.
 */
export function LeaveServerDialog({
  server,
  onOpenChange,
}: {
  server: ServerRecord | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  const layout = useServerLayout(server?.id);
  const members = useServerMemberList(server?.id);
  const currentUser = useCurrentUser();
  const [isWorking, setIsWorking] = useState(false);

  if (!server) return null;

  const isOwner = server.createdBy === currentUser?.id;
  const otherMembers = (members.length || 1) - 1;
  // channels are only held for servers opened or looked at
  const channelCount = layout.loaded ? layout.channels.length : null;

  const close = () => {
    if (!isWorking) onOpenChange(false);
  };

  const confirm = async () => {
    setIsWorking(true);
    try {
      if (isOwner) {
        await serverActions.deleteServer(server.id);
        toast.success(`Deleted ${server.name}`);
      } else {
        await serverActions.leaveServer(server.id);
        toast.success(`You left ${server.name}`);
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(
        isApiErrorResponse(error) && error.message
          ? error.message
          : `Couldn't ${isOwner ? "delete" : "leave"} ${server.name}.`,
      );
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <GlassModal open onOpenChange={(open) => !open && close()}>
      <GlassModalContent className="sm:max-w-[460px] bg-card/90 border-foreground/10">
        {isOwner ? (
          <>
            <GlassModalHeader>
              <GlassModalTitle className="flex items-center gap-2 text-foreground">
                <AlertTriangle size={18} className="text-red-400" /> Leaving deletes {server.name}
              </GlassModalTitle>
              <GlassModalDescription>
                You own this server, and a server can't be left without its owner. Leaving deletes it for everyone.
              </GlassModalDescription>
            </GlassModalHeader>

            <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-foreground/80 space-y-1">
              <p className="font-medium text-foreground">This removes, for good:</p>
              <ul className="list-disc pl-5 space-y-0.5 text-foreground/70">
                <li>
                  {channelCount === null ? "every channel" : `all ${channelCount} channels`}, and every message in them
                </li>
                <li>its roles, bans and pending invites</li>
                <li>uploaded files, server pictures, badges and soundboard clips</li>
                <li>
                  {otherMembers > 0
                    ? `access for the ${otherMembers} other ${otherMembers === 1 ? "member" : "members"}`
                    : "the server itself - nobody else is in it"}
                </li>
              </ul>
              <p className="pt-1 text-foreground/60">Anyone in a call there is disconnected. This can't be undone.</p>
            </div>

            {otherMembers > 0 ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
                <span className="text-sm text-foreground/70">
                  Rather keep it going? Hand it to another member first, then leave.
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  disabled={isWorking}
                  onClick={() => openServerAction({ kind: "transfer", serverId: server.id, leaveAfterwards: true })}>
                  Transfer and leave
                </Button>
              </div>
            ) : null}

            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={close} disabled={isWorking}>
                Keep server
              </Button>
              <HoldToConfirmButton onConfirm={() => void confirm()} disabled={isWorking}>
                {isWorking ? "Deleting..." : "Hold to delete server"}
              </HoldToConfirmButton>
            </div>
          </>
        ) : (
          <>
            <GlassModalHeader>
              <GlassModalTitle className="text-foreground">Leave {server.name}?</GlassModalTitle>
              <GlassModalDescription>
                You won't be able to rejoin unless someone invites you again. Your notification settings for it are
                forgotten.
              </GlassModalDescription>
            </GlassModalHeader>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={close} disabled={isWorking}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => void confirm()} disabled={isWorking}>
                {isWorking ? "Leaving..." : "Leave server"}
              </Button>
            </div>
          </>
        )}
      </GlassModalContent>
    </GlassModal>
  );
}
