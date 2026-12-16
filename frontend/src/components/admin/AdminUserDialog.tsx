import { useEffect, useState, type ReactNode } from "react";
import { OptionTab, OptionTabList } from "../ui/option-tabs";
import { Crown, Gavel, Globe, Loader2, ShieldBan, Trash2 } from "lucide-react";
import { toast } from "sonner";

import {
  displayInstanceDomain,
  api,
  isApiErrorResponse,
  type IAdminUser,
  type IAdminUserSummary,
  type IUserInstanceRole,
} from "@refract-chat/sdk";

import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "../ui/glass-modal";
import { Button } from "../ui/button";
import { cn } from "../ui/utils";
import { ConfirmDialog } from "../ConfirmDialog";
import { UserAvatar } from "../UserAvatar";
import { OptionSelect } from "./OptionSelect";
import { OriginPill, RolePill } from "./UserPills";
import { assignableRoles, INSTANCE_ROLE_LABELS, isRemoteUser } from "../../lib/instanceRoles";
import { describeRequestAge } from "../../lib/friendRequests";

const errorMessage = (error: unknown, fallback: string) =>
  isApiErrorResponse(error) && error.message ? error.message : fallback;

const formatDate = (ms: number) => new Date(ms).toLocaleString();

type Loaded<T> = { status: "idle" | "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

/** Runs `load` while it is given and keeps its outcome; a new `key` or a different `load` starts again. */
function useLoaded<T>(load: (() => Promise<T>) | null, key: unknown): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ status: "idle" });
  const enabled = load !== null;
  useEffect(() => {
    if (!load) {
      setState({ status: "idle" });
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    load()
      .then((data) => !cancelled && setState({ status: "ready", data }))
      .catch(
        (error) => !cancelled && setState({ status: "error", message: errorMessage(error, "Couldn't load this.") }),
      );
    return () => {
      cancelled = true;
    };
  }, [key, enabled]);
  return state;
}

function Panel<T>({
  state,
  empty,
  children,
}: {
  state: Loaded<T>;
  /** shown when a loaded result has nothing in it */
  empty?: (data: T) => string | null;
  children: (data: T) => ReactNode;
}) {
  if (state.status === "error") {
    return (
      <p role="alert" className="text-sm text-destructive">
        {state.message}
      </p>
    );
  }
  if (state.status !== "ready") {
    return (
      <div role="status" className="flex justify-center py-6">
        <Loader2 className="animate-spin text-foreground/40" aria-label="Loading" />
      </div>
    );
  }
  const nothing = empty?.(state.data);
  return nothing ? <p className="text-sm text-foreground/60">{nothing}</p> : <>{children(state.data)}</>;
}

type Tab = "overview" | "servers" | "addresses";

/** one figure in a dialog's overview grid, its label under it */
export function Fact({ label, children, warn }: { label: string; children: ReactNode; warn?: boolean }) {
  return (
    <div className="min-w-0 rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-1.5">
      <p className={cn("truncate text-base font-semibold text-foreground", warn && "text-red-400")}>{children}</p>
      <p className="text-xs text-foreground/60">{label}</p>
    </div>
  );
}

/**
 * An instance admin's view of one account: who they are, the servers they are
 * in, the addresses they connect from, and what can be done about them.
 * Moderators see the overview and can change roles below admin. Nobody
 * sees or chooses anyone's password.
 *
 * Someone from another instance is a copy: their home instance manages the
 * account, so here they can only be allowed or denied.
 */
export function AdminUserDialog({
  user,
  isAdmin,
  currentUserId,
  onOpenChange,
  onUpdated,
  onRefresh,
  onDelete,
  onIpBan,
  onOpenInstance,
}: {
  user: IAdminUserSummary | null;
  /** the viewer is an instance admin, not a moderator */
  isAdmin: boolean;
  currentUserId: number | undefined;
  onOpenChange: (open: boolean) => void;
  onUpdated: (user: IAdminUser) => void | Promise<void>;
  onRefresh: () => Promise<void>;
  /** asks the page to confirm and delete the account */
  onDelete: (user: IAdminUserSummary) => void;
  onIpBan: (user: IAdminUserSummary) => void;
  /** opens another instance on the Federation page; left out where the viewer can't see that page */
  onOpenInstance?: (domain: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const [role, setRole] = useState<IUserInstanceRole>("USER");
  const [savingRole, setSavingRole] = useState(false);
  const [confirmPromote, setConfirmPromote] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  const remote = user ? isRemoteUser(user) : false;
  // a copy never connects from an address here, so there is nothing to show or ban
  const showAddresses = isAdmin && !remote;

  const details = useLoaded(
    isAdmin && user && tab === "servers" ? () => api.admin.getAdminUserDetails(user.guid) : null,
    user?.id,
  );
  const addresses = useLoaded(
    showAddresses && user && tab === "addresses" ? () => api.admin.getUserIpAddresses(user.guid) : null,
    user?.id,
  );

  useEffect(() => {
    setRole(user?.instanceRole ?? "USER");
  }, [user?.id, user?.instanceRole]);

  useEffect(() => {
    setTab("overview");
    setConfirmPromote(false);
    setConfirmReset(false);
  }, [user?.id]);

  if (!user) return null;

  const busy = savingRole || resetting;
  // this dialog closes first, so the instance's own opens over the page it moved to
  const openInstance =
    onOpenInstance &&
    ((domain: string) => {
      onOpenChange(false);
      onOpenInstance(domain);
    });
  const isSelf = user.id === currentUserId;
  // moderators leave admins alone, and nobody changes their own account from here
  const canManage = !isSelf && (isAdmin || user.instanceRole !== "ADMIN");
  const currentRole = user.instanceRole ?? "USER";
  const roles = assignableRoles([user], isAdmin);
  // shown even when this person could not be given it, so the box tells the truth
  const options = roles.includes(currentRole) ? roles : [currentRole, ...roles];
  const promoting = role === "ADMIN" && currentRole !== "ADMIN";
  const lastSeen =
    user.lastSeenAt === undefined
      ? null
      : user.lastSeenAt === null
        ? "Never"
        : (describeRequestAge(new Date(user.lastSeenAt).toISOString()) ?? formatDate(user.lastSeenAt));

  const saveRole = async () => {
    setSavingRole(true);
    try {
      const { user: updated } = await api.admin.updateUserRole(user.guid, role);
      await onUpdated(updated);
      toast.success(`${user.username} is now ${INSTANCE_ROLE_LABELS[role].toLowerCase()}`);
    } catch (error) {
      toast.error(errorMessage(error, "Couldn't change the role."));
      await onRefresh();
    } finally {
      setSavingRole(false);
    }
  };

  // for a profile that breaks the rules; their username and badges stay
  const resetProfile = async () => {
    setResetting(true);
    try {
      await api.admin.resetUserProfile(user.guid);
      toast.success(`Reset ${user.username}'s profile`);
    } catch (error) {
      toast.error(errorMessage(error, "Couldn't reset their profile."));
    } finally {
      setResetting(false);
    }
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: "overview", label: "Overview" },
    ...(isAdmin ? [{ id: "servers" as const, label: `Servers (${user.serverCount})` }] : []),
    ...(showAddresses ? [{ id: "addresses" as const, label: "Addresses" }] : []),
  ];

  return (
    <GlassModal open onOpenChange={(open) => !open && !busy && onOpenChange(false)}>
      <GlassModalContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[620px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="flex items-center gap-3 text-foreground">
            <span aria-hidden="true">
              <UserAvatar user={user} size="md" />
            </span>
            <span className="min-w-0 break-words">Manage {user.username}</span>
          </GlassModalTitle>
          <GlassModalDescription>
            {remote
              ? `A copy of an account from ${displayInstanceDomain(user.instance ?? "")}. They manage it; here you can only allow or deny them.`
              : "Changes apply to the whole instance."}
          </GlassModalDescription>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <RolePill role={user.instanceRole} />
            {remote ? <OriginPill instance={user.instance} onClick={openInstance} /> : null}
            {isSelf ? <span className="text-xs text-foreground/60">This is your account</span> : null}
          </div>
        </GlassModalHeader>

        {tabs.length > 1 ? (
          <OptionTabList aria-label="User details">
            {tabs.map((item) => (
              <OptionTab
                key={item.id}
                id={`admin-user-tab-${item.id}`}
                selected={tab === item.id}
                aria-controls={`admin-user-panel-${item.id}`}
                onClick={() => setTab(item.id)}>
                {item.label}
              </OptionTab>
            ))}
          </OptionTabList>
        ) : null}

        {tab === "overview" ? (
          <div
            role="tabpanel"
            id="admin-user-panel-overview"
            aria-labelledby="admin-user-tab-overview"
            className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Fact label="Servers">{user.serverCount}</Fact>
              <Fact label="Server bans" warn={user.banCount > 0}>
                {user.banCount}
              </Fact>
              <Fact label="Blocked by" warn={user.blockedByCount > 0}>
                {user.blockedByCount}
              </Fact>
              <Fact label="Joined">{new Date(user.createdAt).toLocaleDateString()}</Fact>
              {lastSeen ? <Fact label="Last seen">{remote ? "Not here" : lastSeen}</Fact> : null}
              <Fact label="Home">
                {user.instance && openInstance ? (
                  <button
                    type="button"
                    className="max-w-full truncate underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
                    onClick={() => openInstance(user.instance!)}>
                    {displayInstanceDomain(user.instance)}
                  </button>
                ) : user.instance ? (
                  displayInstanceDomain(user.instance)
                ) : (
                  "This instance"
                )}
              </Fact>
            </div>
            <p className="break-all font-mono text-[11px] text-foreground/50">
              {user.displayName ? `${user.displayName} · ` : ""}
              {user.guid}
            </p>

            {canManage ? (
              <section className="space-y-2 border-t border-foreground/10 pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-foreground">Instance role</span>
                  <OptionSelect
                    label="Instance role"
                    value={role}
                    options={options.map((value) => ({
                      value,
                      label: INSTANCE_ROLE_LABELS[value],
                      disabled: !roles.includes(value),
                    }))}
                    disabled={busy}
                    onChange={setRole}
                    className="min-w-44"
                  />
                  <Button
                    onClick={() => (promoting ? setConfirmPromote(true) : void saveRole())}
                    disabled={busy || role === currentRole}>
                    {savingRole ? "Saving..." : promoting ? "Make admin..." : "Save role"}
                  </Button>
                </div>
                {promoting ? (
                  <p className="rounded-md border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
                    Instance admins can manage every user, server and setting, including other admins. You will be asked
                    to type their username before this goes through.
                  </p>
                ) : null}
                {remote ? (
                  <p className="text-xs text-foreground/60">
                    Denied accounts are refused here and cannot act through{" "}
                    {user.instance && displayInstanceDomain(user.instance)}. Allowing them again lets them back in.
                  </p>
                ) : null}
              </section>
            ) : (
              <p className="border-t border-foreground/10 pt-4 text-xs text-foreground/60">
                {isSelf
                  ? "Change your own account in Settings."
                  : "Only an instance admin can change another admin's account."}
              </p>
            )}

            {canManage && !remote ? (
              <section className="flex flex-wrap items-center gap-2 border-t border-foreground/10 pt-4">
                <Button
                  variant="outline"
                  className="border-red-600/50 text-red-400 hover:bg-red-900/30 hover:text-red-300"
                  disabled={busy}
                  title="Clear their display name, tagline, bio, colours, custom CSS and pictures"
                  onClick={() => setConfirmReset(true)}>
                  {resetting ? "Resetting..." : "Reset profile"}
                </Button>
                {isAdmin && user.instanceRole !== "ADMIN" ? (
                  <Button
                    variant="outline"
                    className="border-red-600/50 text-red-400 hover:bg-red-900/30 hover:text-red-300"
                    disabled={busy}
                    onClick={() => onIpBan(user)}>
                    <ShieldBan size={14} /> IP ban
                  </Button>
                ) : null}
                {isAdmin ? (
                  <Button
                    variant="outline"
                    className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={busy}
                    onClick={() => onDelete(user)}>
                    <Trash2 size={14} /> Delete
                  </Button>
                ) : null}
              </section>
            ) : null}
            {isAdmin && canManage && remote ? (
              <p className="border-t border-foreground/10 pt-4 text-xs text-foreground/60">
                <Globe size={12} className="mr-1 inline" aria-hidden="true" />
                This account is held by {user.instance && displayInstanceDomain(user.instance)}, so it has no address to
                ban here and is not deleted from this instance. Deny it above to shut it out.
              </p>
            ) : null}
          </div>
        ) : null}

        {tab === "servers" && isAdmin ? (
          <div
            role="tabpanel"
            id="admin-user-panel-servers"
            aria-labelledby="admin-user-tab-servers"
            className="space-y-5">
            <Panel
              state={details}
              empty={(data) => (data.memberships.length + data.bans.length === 0 ? "Not in any server." : null)}>
              {(data) => (
                <>
                  <section className="space-y-2">
                    <h3 className="text-sm font-medium text-foreground">Member of {data.memberships.length}</h3>
                    {data.memberships.length === 0 ? (
                      <p className="text-sm text-foreground/60">Not in any server.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {data.memberships.map((membership) => (
                          <li
                            key={membership.serverId}
                            className="rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="break-words text-sm font-medium text-foreground">
                                {membership.serverName}
                              </span>
                              {membership.isOwner ? (
                                <span className="inline-flex items-center gap-1 text-xs text-amber-300">
                                  <Crown size={12} aria-hidden="true" /> Owner
                                </span>
                              ) : null}
                              <OriginPill instance={membership.instance} onClick={openInstance} />
                              {membership.timeoutUntil ? (
                                <span className="text-xs text-red-400">
                                  Timed out until {formatDate(membership.timeoutUntil)}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 text-xs text-foreground/60">
                              {membership.nickname ? `Nickname ${membership.nickname} · ` : ""}
                              {membership.roles.length > 0 ? membership.roles.join(", ") : "No roles"} · joined{" "}
                              {new Date(membership.joinedAt).toLocaleDateString()}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section className="space-y-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                      <Gavel size={14} aria-hidden="true" /> Server bans in force ({data.bans.length})
                    </h3>
                    {data.bans.length === 0 ? (
                      <p className="text-sm text-foreground/60">None.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {data.bans.map((ban) => (
                          <li key={ban.serverId} className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2">
                            <p className="break-words text-sm font-medium text-foreground">{ban.serverName}</p>
                            <p className="text-xs text-foreground/60">
                              {ban.reason ? `“${ban.reason}” · ` : ""}
                              by {ban.bannedByUsername ? `@${ban.bannedByUsername}` : "a removed account"} on{" "}
                              {new Date(ban.createdAt).toLocaleDateString()} ·{" "}
                              {ban.expiresAt ? `until ${formatDate(ban.expiresAt)}` : "permanent"}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </>
              )}
            </Panel>
          </div>
        ) : null}

        {tab === "addresses" && showAddresses ? (
          <div
            role="tabpanel"
            id="admin-user-panel-addresses"
            aria-labelledby="admin-user-tab-addresses"
            className="space-y-3">
            <Panel
              state={addresses}
              empty={(data) => (data.addresses.length === 0 ? "No addresses recorded yet." : null)}>
              {(data) => (
                <>
                  <p className="text-xs text-foreground/60">
                    Addresses this account has connected from, most recent first. Banning one affects everyone who
                    connects from it.
                  </p>
                  <ul className="space-y-1.5">
                    {data.addresses.map((entry) => (
                      <li
                        key={entry.address}
                        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2">
                        <span className="font-mono text-sm text-foreground">{entry.address}</span>
                        <span className="text-xs text-foreground/60">
                          {entry.banned ? <span className="mr-2 font-medium text-red-400">Banned</span> : null}
                          first {new Date(entry.firstSeenAt).toLocaleDateString()} · last {formatDate(entry.lastSeenAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Panel>
          </div>
        ) : null}

        <div className="flex justify-end">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Done
          </Button>
        </div>

        <ConfirmDialog
          open={confirmPromote}
          onOpenChange={setConfirmPromote}
          title={`Make ${user.username} an instance admin?`}
          description="Instance admins can manage every user, server and setting on this instance, including other admins. This is hard to take back if they remove you."
          confirmText="Make admin"
          confirmPhrase={user.username}
          onConfirm={() => void saveRole()}
        />
        <ConfirmDialog
          open={confirmReset}
          onOpenChange={setConfirmReset}
          title={`Reset ${user.username}'s profile?`}
          description="Their display name, tagline, bio, colours, custom CSS and pictures will be removed. This can't be undone."
          confirmText="Reset profile"
          onConfirm={() => void resetProfile()}
        />
      </GlassModalContent>
    </GlassModal>
  );
}
