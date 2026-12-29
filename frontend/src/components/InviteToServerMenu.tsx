import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { api, describeServerInviteError } from "@refract-chat/sdk";

import { ContextMenuItem, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger } from "./ui/context-menu";
import { ServerGlyph } from "./ServerGlyph";
import { useServers } from "../hooks/useServers";
import { serverSiteUrl } from "../lib/invites";
import type { ServerRecord } from "../lib/stores/serverStore";

type InvitableState =
  | { status: "idle" | "loading" | "error" }
  | { status: "ready"; serverIds: Set<number>; bannedServerIds: Set<number> };

/**
 * "Invite to server": the servers you could invite this friend to, one click
 * each. The invite reaches them as a link in a direct message.
 *
 * Asked of the server every time it opens rather than worked out from what the
 * client holds. Whether you may invite there, and whether they are already
 * in or banned, are the server's to say, and a list derived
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
      });
    } catch (error) {
      console.debug("failed to load servers to invite to:", error);
      setInvitable({ status: "error" });
    }
  };

  const invite = async (server: ServerRecord) => {
    try {
      await api.server.sendInvite(server.id, userGuid, serverSiteUrl(server.instance));
      toast.success(`Invited ${displayName} to ${server.name}`);
    } catch (error) {
      toast.error(describeServerInviteError(error, server.name));
    }
  };

  // in the order of the server list, which is the order the user knows them in
  const choices =
    invitable.status === "ready"
      ? servers.filter((server) => invitable.serverIds.has(server.id) || invitable.bannedServerIds.has(server.id))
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
            const banned = invitable.bannedServerIds.has(server.id);
            return (
              <ContextMenuItem
                key={server.id}
                disabled={banned}
                onClick={() => void invite(server)}
                className="cursor-pointer">
                <ServerGlyph name={server.name} icon={server.icon} className="size-5 text-[9px]" />
                <span className="min-w-0 flex-1 truncate">{server.name}</span>
                {banned && <span className="text-xs text-muted-foreground">Banned</span>}
              </ContextMenuItem>
            );
          })}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}
