import { useCallback, useEffect, useState } from "react";
import { Copy, Link2, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { api, IServerInviteLink, isApiErrorResponse } from "@refract-chat/sdk";

import { useCurrentUser } from "../../hooks/useCurrentUser";
import { copyToClipboard } from "../../lib/clipboard";
import { UserAvatar } from "../UserAvatar";
import { Button } from "../ui/button";
import { describeExpiry, InviteLinkCreator } from "./InviteLinkCreator";
import { serverInviteLinkUrl } from "../../lib/invites";
import { useCurrentServer } from "../../hooks/useSelection";
import { usePermissions } from "../../hooks/usePermissions";
import { InfoHint } from "../ui/info-hint";

const describe = (error: unknown, fallback: string) =>
  isApiErrorResponse(error) && error.message ? error.message : fallback;

/**
 * The server's invite links that still work: who made each, how often it has
 * been used, and when it stops. Someone who may manage invites sees and can
 * revoke everyone's; anyone else sees their own.
 */
export function ServerInvitesTab() {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const currentUser = useCurrentUser();
  const serverId = currentServer?.id;
  const canCreate = hasServerPermission("create_invites");
  const canManage = hasServerPermission("manage_invites");

  const [links, setLinks] = useState<IServerInviteLink[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!serverId) return;
    try {
      const res = await api.server.listInviteLinks(serverId);
      setLinks(res.links);
      setLoadError(null);
    } catch (error) {
      setLoadError(describe(error, "Couldn't load the invite links."));
    }
  }, [serverId]);

  useEffect(() => {
    setLinks(null);
    void load();
  }, [load]);

  const revoke = async (link: IServerInviteLink) => {
    if (!serverId) return;
    try {
      await api.server.revokeInviteLink(serverId, link.code);
      setLinks((current) => current?.filter((entry) => entry.code !== link.code) ?? null);
      toast.success("Invite link revoked");
    } catch (error) {
      toast.error(describe(error, "Couldn't revoke the link."));
      void load();
    }
  };

  if (!currentServer) return null;

  return (
    <div className="space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex items-center">
        <h3 className="text-sm font-medium text-foreground">Invite links</h3>
        <InfoHint>
          Anyone signed in can join {currentServer.name} with one of these links until it expires or runs out of uses.
          {canManage ? "" : " You can see and revoke the links you made."}
        </InfoHint>
      </div>

      {canCreate ? (
        <section className="space-y-2 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
          <h4 className="text-xs font-bold text-foreground/70 uppercase tracking-wide">New link</h4>
          <InviteLinkCreator
            serverId={currentServer.id}
            onCreated={(link) =>
              setLinks((current) => [link, ...(current ?? []).filter((entry) => entry.code !== link.code)])
            }
          />
        </section>
      ) : null}

      {loadError ? (
        <p className="text-sm text-red-400">
          {loadError}{" "}
          <button className="underline" onClick={() => void load()}>
            Try again
          </button>
        </p>
      ) : links === null ? (
        <p className="text-sm text-foreground/50">Loading invite links…</p>
      ) : links.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-foreground/15 py-10 text-foreground/45">
          <Link2 size={22} />
          <p className="text-sm">No invite links are active.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {links.map((link) => {
            const creator = link.createdBy?.username ?? "Deleted user";
            const mayRevoke = canManage || link.createdBy?.id === currentUser?.id;
            return (
              <div
                key={link.code}
                className="flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
                <UserAvatar
                  user={link.createdBy}
                  name={creator}
                  size="md"
                  avatarClassName="w-9 h-9 border border-foreground/10"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-sm text-foreground">{link.code}</div>
                  <div className="truncate text-xs text-foreground/45">
                    By {creator} · {link.uses}
                    {link.maxUses ? `/${link.maxUses}` : ""} {link.uses === 1 && !link.maxUses ? "use" : "uses"} ·{" "}
                    {describeExpiry(link.expiresAt)}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Copy invite link ${link.code}`}
                  onClick={() =>
                    void copyToClipboard(serverInviteLinkUrl(link.code, currentServer?.instance), "Invite link")
                  }
                  className="shrink-0 text-xs">
                  <Copy size={13} />
                </Button>
                {mayRevoke ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Revoke invite link ${link.code}`}
                    onClick={() => void revoke(link)}
                    className="shrink-0 text-xs text-red-400 hover:text-red-300">
                    <Trash2 size={13} />
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
