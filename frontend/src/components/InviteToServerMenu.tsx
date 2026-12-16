import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { api, describeServerInviteError } from "@refract-chat/sdk";

import { ContextMenuItem, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger } from "./ui/context-menu";
import { ServerGlyph } from "./ServerGlyph";
import { useServers } from "../hooks/useServers";
import type { ServerRecord } from "../lib/stores/serverStore";

type InvitableState =
  | { status: "idle" | "loading" | "error" }
  | { status: "ready"; serverIds: Set<number>; bannedServerIds: Set<number>; pendingServerIds: Set<number> };

/**
 * "Invite to server": the servers you could invite this friend to, one click
 * each. The invite reaches them as a direct message they accept or decline.
 *
 * Asked of the server every time it opens rather than worked out from what the
 * client holds. Whether you may invite there, whether they are already in,
 * banned or invited already are all the server's to say, and a list derived
 * here would be stale the moment anyone joined anything.
 */
export function InviteToServerMenu({ userGuid, displayName }: { userGuid: string; displayName: string }) {
  const servers = useServers();
  const [invitable, setInvitable] = useState<InvitableState>({ status: "idle" });

  const load = async () => {
    // reopening keeps the last answer on screen while it is asked again
    setInvitable((current) => (current.status === "ready" ? current : { status: "loading" }));
    try {
      const res = await api.server.getInvitableServers(userGuid);
      setInvitable({
        status: "ready",
        serverIds: new Set(res.serverIds ?? []),
        bannedServerIds: new Set(res.bannedServerIds ?? []),
        pendingServerIds: new Set(res.pendingServerIds ?? []),
      });
    } catch (error) {
      console.debug("failed to load servers to invite to:", error);
      setInvitable({ status: "error" });
    }
  };

  const invite = async (server: ServerRecord) => {
    try {
      await api.server.sendInvite(server.id, userGuid);
      toast.success(`Invited ${displayName} to ${server.name}`);
    } catch (error) {
      toast.error(describeServerInviteError(error, displayName, server.name));
    }
  };

  // in the order of the server list, which is the order the user knows them in
  const choices =
    invitable.status === "ready"
      ? servers.filter(
          (server) =>
            invitable.serverIds.has(server.id) ||
            invitable.bannedServerIds.has(server.id) ||
            invitable.pendingServerIds.has(server.id),
        )
      : [];

  return (
    <ContextMenuSub onOpenChange={(open) => open && void load()}>
      <ContextMenuSubTrigger className="cursor-pointer">
        <Send size={16} />
        Invite to server
      </ContextMenuSubTrigger>

      <ContextMenuSubContent className="w-60 max-h-80 overflow-y-auto">
        {(invitable.status === "idle" || invitable.status === "loading") && (
          <ContextMenuItem disabled>
            <Loader2 size={16} className="animate-spin" />
            Loading servers…
          </ContextMenuItem>
        )}

        {invitable.status === "error" && <ContextMenuItem disabled>Could not load your servers</ContextMenuItem>}

        {invitable.status === "ready" && choices.length === 0 && (
          <ContextMenuItem disabled className="whitespace-normal">
            No servers to invite {displayName} to
          </ContextMenuItem>
        )}

        {invitable.status === "ready" &&
          choices.map((server) => {
            const note = invitable.bannedServerIds.has(server.id)
              ? "Banned"
              : invitable.pendingServerIds.has(server.id)
                ? "Invited"
                : null;
            return (
              <ContextMenuItem
                key={server.id}
                disabled={note !== null}
                onClick={() => void invite(server)}
                className="cursor-pointer">
                <ServerGlyph name={server.name} icon={server.icon} className="size-5 text-[9px]" />
                <span className="min-w-0 flex-1 truncate">{server.name}</span>
                {note && <span className="text-xs text-muted-foreground">{note}</span>}
              </ContextMenuItem>
            );
          })}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}
