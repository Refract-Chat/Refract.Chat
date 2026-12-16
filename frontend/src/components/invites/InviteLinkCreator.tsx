import { useState } from "react";
import { Copy, Link2, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { api, IServerInviteLink, isApiErrorResponse } from "@refract-chat/sdk";

import { copyToClipboard } from "../../lib/clipboard";
import { useServer } from "../../hooks/useServers";
import { serverInviteLinkUrl } from "../../lib/invites";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

export const LINK_EXPIRIES: readonly { label: string; seconds: number | null }[] = [
  { label: "30 minutes", seconds: 30 * 60 },
  { label: "1 hour", seconds: HOUR },
  { label: "6 hours", seconds: 6 * HOUR },
  { label: "1 day", seconds: DAY },
  { label: "7 days", seconds: 7 * DAY },
  { label: "30 days", seconds: 30 * DAY },
  { label: "Never", seconds: null },
];

export const LINK_MAX_USES: readonly { label: string; uses: number | null }[] = [
  { label: "No limit", uses: null },
  { label: "1 use", uses: 1 },
  { label: "5 uses", uses: 5 },
  { label: "10 uses", uses: 10 },
  { label: "25 uses", uses: 25 },
  { label: "100 uses", uses: 100 },
];

const NEVER = "never";
const UNLIMITED = "unlimited";

/** "expires in 3 hours", "never expires", "expired" */
export function describeExpiry(expiresAt: string | null): string {
  if (!expiresAt) return "never expires";
  const ms = Date.parse(expiresAt) - Date.now();
  if (ms <= 0) return "expired";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `expires in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `expires in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  return `expires in ${Math.round(hours / 24)} days`;
}

/**
 * Make an invite link and hand it over: choose how long it lasts and how many
 * times it works, then copy it. Anyone signed in can join with it.
 */
export function InviteLinkCreator({
  serverId,
  onCreated,
}: {
  serverId: number;
  onCreated?: (link: IServerInviteLink) => void;
}) {
  const [expiry, setExpiry] = useState<string>(String(7 * DAY));
  const [maxUses, setMaxUses] = useState<string>(UNLIMITED);
  const [link, setLink] = useState<IServerInviteLink | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  // a link to a server another instance owns is an address there
  const instance = useServer(serverId)?.instance;

  const create = async () => {
    setIsCreating(true);
    try {
      const res = await api.server.createInviteLink(serverId, {
        expiresInSeconds: expiry === NEVER ? null : Number(expiry),
        maxUses: maxUses === UNLIMITED ? null : Number(maxUses),
      });
      setLink(res.link);
      onCreated?.(res.link);
    } catch (error) {
      toast.error(isApiErrorResponse(error) && error.message ? error.message : "Couldn't make a link.");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="space-y-2">
      {link ? (
        <div className="space-y-1">
          <div className="flex gap-2">
            <Input
              readOnly
              value={serverInviteLinkUrl(link.code, instance)}
              aria-label="Invite link"
              onFocus={(event) => event.target.select()}
            />
            <Button
              type="button"
              onClick={() => void copyToClipboard(serverInviteLinkUrl(link.code, instance), "Invite link")}
              className="shrink-0 bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
              <Copy size={14} /> Copy
            </Button>
          </div>
          <p className="text-xs text-foreground/45">
            {describeExpiry(link.expiresAt)}
            {link.maxUses ? `, works ${link.maxUses} ${link.maxUses === 1 ? "time" : "times"}` : ""}.{" "}
            <button type="button" className="underline hover:text-foreground" onClick={() => setLink(null)}>
              Make another
            </button>
          </p>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[8rem] flex-1 space-y-1">
            <span className="text-xs text-foreground/55">Expires after</span>
            <Select value={expiry} onValueChange={setExpiry}>
              <SelectTrigger aria-label="Expires after">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LINK_EXPIRIES.map((option) => (
                  <SelectItem key={option.label} value={option.seconds === null ? NEVER : String(option.seconds)}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-[8rem] flex-1 space-y-1">
            <span className="text-xs text-foreground/55">Uses</span>
            <Select value={maxUses} onValueChange={setMaxUses}>
              <SelectTrigger aria-label="Uses">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LINK_MAX_USES.map((option) => (
                  <SelectItem key={option.label} value={option.uses === null ? UNLIMITED : String(option.uses)}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            onClick={() => void create()}
            disabled={isCreating}
            className="shrink-0 bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
            {isCreating ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}
            Make link
          </Button>
        </div>
      )}
    </div>
  );
}
