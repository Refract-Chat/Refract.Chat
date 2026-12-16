import { Ban, Crown, KeyRound, Shield } from "lucide-react";
import type { IAdminFederatedInstance, IUserInstanceRole } from "@refract-chat/sdk";

import { cn } from "../ui/utils";
import { INSTANCE_ROLE_LABELS } from "../../lib/instanceRoles";
import { FederationPill } from "../FederationPill";

const pill =
  "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4";

const ROLE_STYLES: Record<IUserInstanceRole, string> = {
  ADMIN: "border-amber-400/40 bg-amber-400/10 text-amber-300",
  MOD: "border-sky-400/40 bg-sky-400/10 text-sky-300",
  USER: "border-foreground/15 bg-foreground/5 text-foreground/70",
  NEW: "border-yellow-400/40 bg-yellow-400/10 text-yellow-300",
  DENIED: "border-red-500/40 bg-red-500/10 text-red-400",
};

/** an account's instance role, coloured so that the ones that matter stand out in a long list */
export function RolePill({ role }: { role: IUserInstanceRole | null | undefined }) {
  const value = role ?? "USER";
  return (
    <span className={cn(pill, ROLE_STYLES[value])}>
      {value === "ADMIN" ? <Crown size={11} aria-hidden="true" /> : null}
      {value === "MOD" ? <Shield size={11} aria-hidden="true" /> : null}
      {INSTANCE_ROLE_LABELS[value] ?? value}
    </span>
  );
}

/**
 * where an account lives: the instance it comes from, or nothing at all for
 * this instance's own. With `onClick` it opens that instance on the
 * Federation page.
 */
export function OriginPill({
  instance,
  onClick,
}: {
  instance: string | null | undefined;
  onClick?: (instance: string) => void;
}) {
  return <FederationPill instance={instance} onClick={onClick} />;
}

const TRUST_LABELS: Record<IAdminFederatedInstance["trust"], string> = {
  approved: "Approved",
  pending: "Awaiting approval",
  rejected: "Rejected",
};

const TRUST_STYLES: Record<IAdminFederatedInstance["trust"], string> = {
  approved: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  pending: "border-yellow-400/40 bg-yellow-400/10 text-yellow-300",
  rejected: "border-red-500/40 bg-red-500/10 text-red-400",
};

/** whether we talk to another instance; a new key waiting is shown beside it, as it stops that too */
export function TrustPill({ instance }: { instance: Pick<IAdminFederatedInstance, "trust" | "pendingKey"> }) {
  return (
    <>
      <span className={cn(pill, TRUST_STYLES[instance.trust])}>{TRUST_LABELS[instance.trust]}</span>
      {instance.pendingKey ? (
        <span className={cn(pill, "border-yellow-400/40 bg-yellow-400/10 text-yellow-300")}>
          <KeyRound size={11} aria-hidden="true" />
          New key
        </span>
      ) : null}
    </>
  );
}

/** what the config's lists say about an instance; nothing when they let it in */
export function PolicyPill({ policy }: { policy: IAdminFederatedInstance["policy"] }) {
  if (policy === "allowed") return null;
  return (
    <span
      className={cn(pill, "border-red-500/40 bg-red-500/10 text-red-400")}
      title={policy === "blocked" ? "On the config's block list" : "Not on the config's allow list"}>
      <Ban size={11} aria-hidden="true" />
      {policy === "blocked" ? "Blocked" : "Not allowed"}
    </span>
  );
}
