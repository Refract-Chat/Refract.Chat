import { useCallback, useEffect, useMemo, useState } from "react";
import { Inbox, MessagesSquare, Send, Server, TriangleAlert, Users, type LucideIcon } from "lucide-react";

import {
  api,
  displayInstanceDomain,
  isApiErrorResponse,
  type IAdminFederatedInstance,
  type IAdminFederationResponse,
} from "@refract-chat/sdk";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { cn } from "../ui/utils";
import { AdminInstanceDialog } from "./AdminInstanceDialog";
import { OptionSelect, type SelectOption } from "./OptionSelect";
import { PolicyPill, TrustPill } from "./UserPills";
import {
  DEFAULT_INSTANCE_QUERY,
  isInstanceFiltered,
  needsDecision,
  queryInstances,
  type InstanceQuery,
  type InstanceSortKey,
  type InstanceState,
} from "../../lib/federationInstances";
import { describeRequestAge } from "../../lib/friendRequests";

const STATE_OPTIONS: SelectOption<InstanceState>[] = [
  { value: "all", label: "All instances" },
  { value: "decision", label: "Waiting on you" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "unavailable", label: "Unreachable" },
  { value: "refused", label: "Refused by config" },
];

const SORT_OPTIONS: SelectOption<InstanceSortKey>[] = [
  { value: "domain", label: "Domain A–Z" },
  { value: "users", label: "Most users" },
  { value: "servers", label: "Most servers" },
  { value: "lastSeen", label: "Heard from recently" },
];

function Count({
  icon: Icon,
  value,
  label,
  warn,
}: {
  icon: LucideIcon;
  value: number;
  label: string;
  /** colour it when there is something to look at */
  warn?: boolean;
}) {
  return (
    <span
      title={`${value} ${label}`}
      className={cn(
        "inline-flex min-w-9 items-center gap-1 tabular-nums",
        value === 0 ? "text-foreground/30" : warn ? "text-amber-300" : "text-foreground/80",
      )}>
      <Icon size={14} aria-hidden={true} />
      {value}
      <span className="sr-only"> {label}</span>
    </span>
  );
}

function ListLine({ label, domains }: { label: string; domains: string[] }) {
  return (
    <p className="text-xs text-foreground/60">
      <span className="text-foreground/80">{label}:</span>{" "}
      {domains.length > 0 ? domains.map(displayInstanceDomain).join(", ") : "none"}
    </p>
  );
}

const errorText = (error: unknown, fallback: string) =>
  isApiErrorResponse(error) && error.message ? error.message : fallback;

/**
 * The other instances this one knows: whether we talk to each, the key it
 * signs with, and how many of its people, servers and conversations we hold.
 * Instance admins approve or refuse instances and new keys here, as the CLI
 * does; the allow and block lists stay in config.
 */
export function InstanceFederationManager({
  focusDomain,
  onShowUsers,
  onDecisionCountChange,
}: {
  /** open this instance once the list is in, as when arriving from someone's origin on the Users page */
  focusDomain?: string | null;
  /** lists the accounts we hold from an instance on the Users page */
  onShowUsers?: (domain: string) => void;
  /** how many instances wait on an admin, for the page's badge */
  onDecisionCountChange?: (count: number) => void;
}) {
  const [overview, setOverview] = useState<IAdminFederationResponse | null>(null);
  const [instances, setInstances] = useState<IAdminFederatedInstance[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState<InstanceQuery>(DEFAULT_INSTANCE_QUERY);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);

  const fetchInstances = useCallback(async (showLoading = true) => {
    if (showLoading) setIsLoading(true);
    setError(null);
    try {
      const fetched = await api.admin.getFederation();
      setOverview(fetched);
      setInstances(fetched.instances ?? []);
    } catch (err) {
      setError(errorText(err, "Couldn't load the other instances. Try refreshing again."));
      console.error("federation fetch error:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchInstances();
  }, [fetchInstances]);

  const decisionCount = instances.filter(needsDecision).length;
  useEffect(() => {
    if (!isLoading) onDecisionCountChange?.(decisionCount);
  }, [decisionCount, isLoading, onDecisionCountChange]);

  // opened once; closing it afterwards leaves the list as it is
  useEffect(() => {
    if (focused || !focusDomain || isLoading) return;
    setFocused(true);
    const target = instances.find((instance) => instance.domain === focusDomain);
    if (target) setDetailId(target.id);
    else setQuery({ ...DEFAULT_INSTANCE_QUERY, search: focusDomain });
  }, [focused, focusDomain, isLoading, instances]);

  const matching = useMemo(() => queryInstances(instances, query), [instances, query]);
  const detail = instances.find((instance) => instance.id === detailId) ?? null;

  const replaceInstance = async (updated: IAdminFederatedInstance) => {
    setInstances((current) => current.map((instance) => (instance.id === updated.id ? updated : instance)));
    await fetchInstances(false);
  };

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <h2 className="text-2xl font-bold text-foreground">Federation</h2>

      {overview ? (
        <div className="space-y-2 rounded-lg border border-foreground/10 bg-foreground/5 p-4">
          {!overview.enabled ? (
            <p role="status" className="text-sm text-amber-300">
              Federation is off: this instance neither talks to nor hears from any other. Turn it on under Config.
            </p>
          ) : null}
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="text-sm text-foreground">
              <span className="text-foreground/60">This instance:</span>{" "}
              {overview.domain ? displayInstanceDomain(overview.domain) : "no domain set"}
            </p>
            <p className="text-sm text-foreground">
              <span className="text-foreground/60">Key:</span>{" "}
              <span className="font-mono">{overview.keyFingerprint ?? "none"}</span>
            </p>
          </div>
          <p className="text-xs text-foreground/60">
            {overview.approvalRequired
              ? "New instances wait for an admin's approval, unless the allow list names them."
              : "New instances are let in without an admin's approval."}
            {overview.setAside > 0
              ? ` ${overview.setAside} events from other instances failed every retry and were set aside.`
              : ""}
          </p>
          <ListLine label="Allow list" domains={overview.allowedInstances} />
          <ListLine label="Block list" domains={overview.blockedInstances} />
          <p className="text-[11px] text-foreground/50">The lists are set under Config → Federation.</p>
        </div>
      ) : null}

      <div className="rounded-lg border border-foreground/10 bg-foreground/5">
        <div className="flex flex-wrap items-center gap-2 border-b border-foreground/10 p-3">
          <Input
            type="search"
            value={query.search}
            onChange={(event) => setQuery((current) => ({ ...current, search: event.target.value }))}
            disabled={isLoading}
            placeholder="Search by domain"
            aria-label="Search instances by domain"
            className="min-w-40 flex-1 basis-48"
          />
          <OptionSelect
            label="Show instances in this state"
            value={query.state}
            options={STATE_OPTIONS}
            disabled={isLoading}
            onChange={(state) => setQuery((current) => ({ ...current, state }))}
          />
          <OptionSelect
            label="Sort instances by"
            value={query.sort}
            options={SORT_OPTIONS}
            disabled={isLoading}
            onChange={(sort) => setQuery((current) => ({ ...current, sort }))}
          />
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-foreground/10 px-3 py-2 text-sm text-foreground/50">
          <span role="status">
            {isLoading
              ? ""
              : matching.length === instances.length
                ? `${instances.length} ${instances.length === 1 ? "instance" : "instances"}`
                : `${matching.length} of ${instances.length} instances`}
            {decisionCount > 0 ? ` · ${decisionCount} waiting on you` : ""}
          </span>
          {isInstanceFiltered(query) ? (
            <Button
              variant="link"
              size="sm"
              className="ml-auto h-auto p-0"
              onClick={() => setQuery({ ...DEFAULT_INSTANCE_QUERY, sort: query.sort })}>
              Clear filters
            </Button>
          ) : null}
        </div>

        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 border-b border-foreground/10 px-3 py-2 text-sm text-destructive">
            <p>{error}</p>
            <Button variant="outline" size="sm" disabled={isLoading} onClick={() => void fetchInstances()}>
              Refresh instances
            </Button>
          </div>
        ) : null}

        {isLoading ? (
          <div className="flex flex-col items-center gap-3 py-12">
            <div className="relative w-8 h-8">
              <div className="absolute inset-0 border-2 border-white/[0.08] rounded-full" />
              <div
                className="absolute inset-0 border-2 border-transparent border-t-[var(--primary)] rounded-full animate-spin"
                style={{ filter: "drop-shadow(0 0 4px var(--primary))" }}
              />
            </div>
            <p className="text-foreground/40 text-sm tracking-wide">loading instances...</p>
          </div>
        ) : matching.length === 0 ? (
          <div className="flex items-center justify-center py-12 text-foreground/60">
            <p>
              {instances.length === 0 ? "no other instances have been in touch" : "no instances match those filters"}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-foreground/10">
            {matching.map((instance) => {
              const seen =
                instance.lastSeenAt !== null ? describeRequestAge(new Date(instance.lastSeenAt).toISOString()) : null;
              return (
                <li key={instance.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
                  <div className="min-w-0 flex-1 basis-56">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="break-all font-semibold text-foreground">
                        {displayInstanceDomain(instance.domain)}
                      </p>
                      <TrustPill instance={instance} />
                      <PolicyPill policy={instance.policy} />
                      {instance.status === "unavailable" ? (
                        <span className="text-xs text-red-400">Unreachable</span>
                      ) : null}
                    </div>
                    <p className="truncate text-xs text-foreground/50">
                      <span className="font-mono">{instance.keyFingerprint ?? "no key yet"}</span>
                      {seen ? ` · heard from ${seen}` : " · never heard from"}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1 text-xs">
                    <Count icon={Users} value={instance.copies.users} label="users" />
                    <Count icon={Server} value={instance.copies.servers} label="servers" />
                    <Count icon={MessagesSquare} value={instance.copies.conversations} label="conversations" />
                    <Count icon={Inbox} value={instance.held} label="events held from it" warn />
                    <Count icon={Send} value={instance.undelivered} label="deliveries waiting for it" warn />
                    <Count icon={TriangleAlert} value={instance.issues} label="deliveries with a problem" warn />
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Manage ${displayInstanceDomain(instance.domain)}`}
                    onClick={() => setDetailId(instance.id)}>
                    Manage
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <AdminInstanceDialog
        instance={detail}
        ownFingerprint={overview?.keyFingerprint ?? null}
        onOpenChange={(isOpen) => !isOpen && setDetailId(null)}
        onUpdated={replaceInstance}
        onWiped={() => fetchInstances(false)}
        onIssuesChanged={() => fetchInstances(false)}
        onShowUsers={onShowUsers}
      />
    </div>
  );
}
