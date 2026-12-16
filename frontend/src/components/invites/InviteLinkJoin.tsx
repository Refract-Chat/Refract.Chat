import { useEffect, useState } from "react";
import { Loader2, Users } from "lucide-react";
import { toast } from "sonner";

import {
  api,
  IInviteLinkPreview,
  isApiErrorResponse,
  normalizeInstanceDomain,
  toApiErrorResponse,
} from "@refract-chat/sdk";

import { getAssetUrl } from "../../lib/media";
import { resolvePublicAppUrl } from "../../lib/storage";
import { Button } from "../ui/button";
import { describeExpiry } from "./InviteLinkCreator";
import { serverActions } from "../../lib/serverActions";

/**
 * The code in an invite link, whether given the whole address
 * (https://chat.example/invite/Ab3dE5gH7j), just its path, or the code alone.
 */
export function parseInviteCode(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const fromPath = trimmed.match(/\/invite\/([A-Za-z0-9_-]+)/);
  if (fromPath) return fromPath[1];
  return /^[A-Za-z0-9_-]{4,32}$/.test(trimmed) ? trimmed : null;
}

/**
 * An invite link's code, and the instance it is for when that is another one:
 * a whole link names its instance by its host, and one that isn't this
 * instance's address is joined through that instance.
 */
export function parseInviteLink(input: string): { code: string; instance: string | null } | null {
  const code = parseInviteCode(input);
  if (!code) return null;
  const trimmed = input.trim();
  if (!/^https?:\/\//i.test(trimmed)) return { code, instance: null };
  const host = normalizeInstanceDomain(trimmed);
  let own: string | null = null;
  try {
    own = normalizeInstanceDomain(resolvePublicAppUrl());
  } catch {
    own = null;
  }
  return { code, instance: host && host !== own ? host : null };
}

const describeLinkError = (error: unknown) => {
  const { code } = toApiErrorResponse(error);
  if (code === "invite_link_not_found") return "That invite link doesn't exist, or has been revoked.";
  if (code === "invite_link_expired")
    return isApiErrorResponse(error) && error.message ? error.message : "That invite link has expired.";
  if (code === "user_banned")
    return "You are banned from that server. A server moderator must lift the ban before you can join.";
  return isApiErrorResponse(error) && error.message ? error.message : "Couldn't open that invite link.";
};

/**
 * What an invite link leads to - the server, who invited you and how many are
 * in it - with a button to join. Someone already in it is offered to open it.
 */
export function InviteLinkJoin({
  code,
  instance = null,
  onJoined,
}: {
  code: string;
  /** another instance whose server this is an invite to */
  instance?: string | null;
  onJoined?: (serverId: number) => void;
}) {
  const { joinWithInviteLink } = serverActions;
  const [invite, setInvite] = useState<IInviteLinkPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isJoining, setIsJoining] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setInvite(null);
    setError(null);
    api.server
      .getInviteLink(code, instance)
      .then((res) => {
        if (!cancelled) setInvite(res.invite);
      })
      .catch((caught) => {
        if (!cancelled) setError(describeLinkError(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [code, instance]);

  const join = async () => {
    setIsJoining(true);
    try {
      const res = await joinWithInviteLink(code, instance);
      if (!res.alreadyMember && invite) toast.success(`Welcome to ${invite.server.name}`);
      onJoined?.(res.serverId);
    } catch (caught) {
      setError(describeLinkError(caught));
    } finally {
      setIsJoining(false);
    }
  };

  if (error) {
    return <p className="rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>;
  }
  if (!invite) {
    return (
      <div className="flex items-center justify-center gap-2 py-6 text-sm text-foreground/50">
        <Loader2 size={16} className="animate-spin" /> Opening the invite…
      </div>
    );
  }

  const { server } = invite;
  const icon = getAssetUrl(server.icon);
  const banner = getAssetUrl(server.banner);
  const initials = server.name
    .split(" ")
    .map((word) => word[0])
    .join("")
    .slice(0, 2);

  return (
    <div className="overflow-hidden rounded-xl border border-foreground/10 bg-foreground/5">
      <div
        className="h-16 bg-gradient-to-r from-foreground/10 to-foreground/5 bg-cover bg-center"
        style={banner ? { backgroundImage: `url(${banner})` } : undefined}
      />
      <div className="-mt-8 space-y-3 p-4 pt-0">
        <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl border-4 border-card bg-foreground/15">
          {icon ? (
            <img src={icon} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="text-lg font-semibold text-foreground">{initials}</span>
          )}
        </div>
        <div className="space-y-1">
          {invite.inviter ? (
            <p className="text-xs text-foreground/50">{invite.inviter.username} invited you to join</p>
          ) : null}
          <h3 className="text-lg font-semibold text-foreground break-words">{server.name}</h3>
          {server.description ? <p className="text-sm text-foreground/60 break-words">{server.description}</p> : null}
          <p className="flex items-center gap-1.5 text-xs text-foreground/45">
            <Users size={12} /> {server.memberCount} {server.memberCount === 1 ? "member" : "members"}
            {invite.isMember ? null : <> · link {describeExpiry(invite.expiresAt)}</>}
          </p>
        </div>
        <Button
          onClick={() => void join()}
          disabled={isJoining}
          className="w-full bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
          {isJoining ? <Loader2 size={14} className="animate-spin" /> : null}
          {invite.isMember ? "Open server" : "Join server"}
        </Button>
      </div>
    </div>
  );
}
