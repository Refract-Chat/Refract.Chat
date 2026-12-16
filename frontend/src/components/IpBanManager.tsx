import { useCallback, useEffect, useState } from "react";
import { Loader2, ShieldBan, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { api, IIpBan, isApiErrorResponse, IUserIpAddress } from "@refract-chat/sdk";

import { Button } from "./ui/button";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalFooter,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { InfoHint } from "./ui/info-hint";

const describe = (error: unknown, fallback: string) =>
  isApiErrorResponse(error) && error.message ? error.message : fallback;

const formatDate = (epochMs: number) =>
  new Date(epochMs).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/**
 * Instance-wide IP bans. A banned address can't reach the API or open a
 * socket, so it can't sign in or register either, whichever account it uses.
 * Instance admins only.
 */
export function IpBanManager() {
  const [bans, setBans] = useState<IIpBan[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [reason, setReason] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [liftingId, setLiftingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.admin.listIpBans();
      setBans(res.bans);
      setLoadError(null);
    } catch (error) {
      setLoadError(describe(error, "Couldn't load the IP bans."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const addBan = async () => {
    if (!address.trim() || isSaving) return;
    setIsSaving(true);
    try {
      const res = await api.admin.createIpBan({ address: address.trim(), reason: reason.trim() || undefined });
      setBans((previous) => [...res.bans, ...(previous ?? [])]);
      setAddress("");
      setReason("");
      toast.success(`Banned ${res.bans.map((ban) => ban.address).join(", ")}`);
    } catch (error) {
      toast.error(describe(error, "Couldn't add that ban."));
    } finally {
      setIsSaving(false);
    }
  };

  const liftBan = async (ban: IIpBan) => {
    setLiftingId(ban.id);
    try {
      await api.admin.deleteIpBan(ban.id);
      setBans((previous) => (previous ?? []).filter((existing) => existing.id !== ban.id));
      toast.success(`Lifted the ban on ${ban.address}`);
    } catch (error) {
      toast.error(describe(error, "Couldn't lift that ban."));
    } finally {
      setLiftingId(null);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div>
        <div className="flex items-center">
          <h2 className="text-2xl font-bold text-foreground">IP Bans</h2>
          <InfoHint>
            A banned address can't use this instance at all, including signing in or registering. Live connections from
            it end straight away. To ban everything a user has connected from, use IP ban on the Users page.
          </InfoHint>
        </div>
      </div>

      <div className="bg-foreground/5 border border-foreground/10 rounded-lg p-4 space-y-3">
        <div className="flex gap-2">
          <Input
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && void addBan()}
            placeholder="203.0.113.7, 2001:db8::1 or 203.0.113.0/24"
            aria-label="Address or CIDR range to ban"
            className="flex-1 font-mono bg-foreground/10 border-foreground/20 text-foreground placeholder:text-foreground/40"
          />
          <Button onClick={() => void addBan()} disabled={!address.trim() || isSaving} variant="destructive">
            {isSaving ? <Loader2 size={16} className="animate-spin" /> : <ShieldBan size={16} />}
            Ban
          </Button>
        </div>
        <Input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={512}
          placeholder="Reason (only instance admins see this)"
          aria-label="Reason"
          className="bg-foreground/10 border-foreground/20 text-foreground placeholder:text-foreground/40"
        />
      </div>

      {loadError ? (
        <p className="text-sm text-red-400">{loadError}</p>
      ) : bans === null ? (
        <div className="flex justify-center py-8">
          <Loader2 className="animate-spin text-foreground/40" />
        </div>
      ) : bans.length === 0 ? (
        <p className="py-8 text-center text-sm text-foreground/40">No addresses are banned.</p>
      ) : (
        <div className="space-y-2">
          {bans.map((ban) => (
            <div
              key={ban.id}
              className="flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-mono text-sm text-foreground">{ban.address}</p>
                {ban.reason && <p className="truncate text-xs text-foreground/70">{ban.reason}</p>}
                <p className="text-xs text-foreground/40">
                  {ban.username ? `from @${ban.username} · ` : ""}
                  by {ban.createdByUsername ? `@${ban.createdByUsername}` : "a removed account"} on{" "}
                  {formatDate(ban.createdAt)}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void liftBan(ban)}
                disabled={liftingId === ban.id}
                aria-label={`Lift the ban on ${ban.address}`}>
                {liftingId === ban.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                Lift
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface IpBanUserDialogProps {
  user: { id: number; guid: string; username: string } | null;
  onOpenChange: (open: boolean) => void;
}

/** Ban every address a user has connected from, after showing them. */
export function IpBanUserDialog({ user, onOpenChange }: IpBanUserDialogProps) {
  const [addresses, setAddresses] = useState<IUserIpAddress[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setAddresses(null);
    setLoadError(null);
    setReason("");
    if (!user) return;

    let cancelled = false;
    api.admin
      .getUserIpAddresses(user.guid)
      .then((res) => !cancelled && setAddresses(res.addresses))
      .catch((error) => !cancelled && setLoadError(describe(error, "Couldn't load this user's addresses.")));
    return () => {
      cancelled = true;
    };
  }, [user]);

  const unbanned = addresses?.filter((entry) => !entry.banned) ?? [];

  const banUser = async () => {
    if (!user || isSaving) return;
    setIsSaving(true);
    try {
      const res = await api.admin.createIpBan({ userGuid: user.guid, reason: reason.trim() || undefined });
      const skipped = res.skipped.map((entry) => `${entry.address} (${entry.reason})`).join(", ");
      if (res.bans.length > 0) toast.success(`Banned ${res.bans.length} address(es) used by @${user.username}`);
      if (skipped) toast.warning(`Not banned: ${skipped}`);
      onOpenChange(false);
    } catch (error) {
      toast.error(describe(error, `Couldn't IP ban @${user.username}.`));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <GlassModal open={user !== null} onOpenChange={onOpenChange}>
      <GlassModalContent className="sm:max-w-[480px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">IP ban @{user?.username}</GlassModalTitle>
          <GlassModalDescription>
            Bans every address below from the whole instance, for every account that uses it. Their account itself is
            left as it is.
          </GlassModalDescription>
        </GlassModalHeader>

        {loadError ? (
          <p className="text-sm text-red-400">{loadError}</p>
        ) : addresses === null ? (
          <div className="flex justify-center py-6">
            <Loader2 className="animate-spin text-foreground/40" />
          </div>
        ) : addresses.length === 0 ? (
          <p className="text-sm text-foreground/60">
            No addresses have been recorded for this user yet. Ban an address directly on the IP Bans page instead.
          </p>
        ) : (
          <ul className="max-h-48 space-y-1 overflow-y-auto">
            {addresses.map((entry) => (
              <li key={entry.address} className="flex items-center justify-between gap-3 text-sm">
                <span className="font-mono text-foreground">{entry.address}</span>
                <span className="text-xs text-foreground/50">
                  {entry.banned ? "already banned" : `last seen ${formatDate(entry.lastSeenAt)}`}
                </span>
              </li>
            ))}
          </ul>
        )}

        {unbanned.length > 0 && (
          <Textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={512}
            placeholder="Reason (only instance admins see this)"
            className="bg-foreground/10 border-foreground/20 text-foreground placeholder:text-foreground/40"
          />
        )}

        <GlassModalFooter className="mt-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void banUser()} disabled={unbanned.length === 0 || isSaving}>
            {isSaving && <Loader2 size={16} className="animate-spin" />}
            Ban {unbanned.length} address{unbanned.length === 1 ? "" : "es"}
          </Button>
        </GlassModalFooter>
      </GlassModalContent>
    </GlassModal>
  );
}
