import { useCallback, useEffect, useMemo, useState } from "react";
import { Gavel, Server, Trash2, UserX, type LucideIcon } from "lucide-react";
import { toast } from "sonner";

import {
  api,
  isApiErrorResponse,
  type IAdminUser,
  type IAdminUserSummary,
  type IUserInstanceRole,
} from "@refract-chat/sdk";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { cn } from "../ui/utils";
import { ConfirmDialog } from "../ConfirmDialog";
import { IpBanUserDialog } from "../IpBanManager";
import { UserAvatar } from "../UserAvatar";
import { AdminUserDialog } from "./AdminUserDialog";
import { OptionSelect, type SelectOption } from "./OptionSelect";
import { OriginPill, RolePill } from "./UserPills";
import {
  assignableRoles,
  DEFAULT_USER_QUERY,
  INSTANCE_ROLE_LABELS,
  isFiltered,
  isRemoteUser,
  queryInstanceUsers,
  remoteInstancesOf,
  type InstanceUserQuery,
  type UserFlag,
  type UserOrigin,
  type UserSortDirection,
  type UserSortKey,
} from "../../lib/instanceRoles";
import { describeRequestAge } from "../../lib/friendRequests";
import { getUsername } from "../../lib/userNames";

// also the most one request can change, so a page is never more than one batch
const PAGE_SIZE = 100;
const MAX_SELECTED = 100;

const ROLE_OPTIONS: SelectOption<IUserInstanceRole | "all">[] = [
  { value: "all", label: "All roles" },
  ...(Object.keys(INSTANCE_ROLE_LABELS) as IUserInstanceRole[]).map((role) => ({
    value: role,
    label: INSTANCE_ROLE_LABELS[role],
  })),
];

const FLAG_OPTIONS: SelectOption<UserFlag>[] = [
  { value: "any", label: "Any bans or blocks" },
  { value: "bans", label: "With server bans" },
  { value: "blocked", label: "Blocked by others" },
];

// one choice sets both the sort and its direction, so there is no second control to flip
const SORT_OPTIONS: { value: string; label: string; sort: UserSortKey; direction: UserSortDirection; admin?: true }[] =
  [
    { value: "joined:desc", label: "Newest first", sort: "joined", direction: "desc" },
    { value: "joined:asc", label: "Oldest first", sort: "joined", direction: "asc" },
    { value: "name:asc", label: "Name A–Z", sort: "name", direction: "asc" },
    { value: "name:desc", label: "Name Z–A", sort: "name", direction: "desc" },
    { value: "servers:desc", label: "Most servers", sort: "servers", direction: "desc" },
    { value: "bans:desc", label: "Most server bans", sort: "bans", direction: "desc" },
    { value: "blockedBy:desc", label: "Most blocked", sort: "blockedBy", direction: "desc" },
    { value: "lastSeen:desc", label: "Seen recently", sort: "lastSeen", direction: "desc", admin: true },
    { value: "lastSeen:asc", label: "Seen longest ago", sort: "lastSeen", direction: "asc", admin: true },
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
        value === 0 ? "text-foreground/30" : warn ? "text-red-400" : "text-foreground/80",
      )}>
      <Icon size={14} aria-hidden={true} />
      {value}
      <span className="sr-only"> {label}</span>
    </span>
  );
}

const errorText = (error: unknown, fallback: string) =>
  isApiErrorResponse(error) && error.message ? error.message : fallback;

/**
 * The instance's accounts: search, filter and sort them, look into one, and
 * change or remove several at once.
 *
 * Instance admins also see when each was last seen and can open the servers
 * and addresses behind an account; moderators manage roles below admin.
 */
export function InstanceUsersManager({
  isAdmin,
  currentUserId,
  onUsersChanged,
  onBusyChange,
  initialOrigin,
  onOpenInstance,
}: {
  isAdmin: boolean;
  currentUserId: number | undefined;
  /** the page's own numbers (statistics, who awaits approval) depend on these accounts */
  onUsersChanged: () => void | Promise<void>;
  /** accounts are being changed, so the surrounding dialog should stay open until that is done */
  onBusyChange?: (busy: boolean) => void;
  /** start filtered to where accounts come from, as when arriving from an instance on the Federation page */
  initialOrigin?: UserOrigin;
  /** opens another instance on the Federation page; left out where the viewer can't see that page */
  onOpenInstance?: (domain: string) => void;
}) {
  const [users, setUsers] = useState<IAdminUserSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState<InstanceUserQuery>(() =>
    initialOrigin ? { ...DEFAULT_USER_QUERY, origin: initialOrigin } : DEFAULT_USER_QUERY,
  );
  const [shownCount, setShownCount] = useState(PAGE_SIZE);
  const [selectedUserIds, setSelectedUserIds] = useState<number[]>([]);
  const [bulkRole, setBulkRole] = useState<IUserInstanceRole>("USER");
  const [detailId, setDetailId] = useState<number | null>(null);
  const [ipBanTarget, setIpBanTarget] = useState<{ id: number; guid: string; username: string } | null>(null);
  const [userAction, setUserAction] = useState<
    | { kind: "delete"; users: IAdminUserSummary[] }
    | { kind: "role"; users: IAdminUserSummary[]; role: IUserInstanceRole }
    | null
  >(null);
  const [mutatingUsers, setMutatingUsers] = useState(false);
  const [userActionError, setUserActionError] = useState<string | null>(null);

  const fetchUsers = useCallback(async (showLoading = true) => {
    if (showLoading) setIsLoading(true);
    setError(null);
    try {
      const { users: fetched } = await api.admin.getAdminUsers();
      const list = fetched ?? [];
      setUsers(list);
      setSelectedUserIds((current) => current.filter((id) => list.some((user) => user.id === id)));
    } catch (err) {
      setError(errorText(err, "Couldn't refresh instance data. Try refreshing again."));
      console.error("admin fetch error:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchUsers();
  }, [fetchUsers]);

  useEffect(() => {
    onBusyChange?.(mutatingUsers);
    return () => onBusyChange?.(false);
  }, [mutatingUsers, onBusyChange]);

  // the instance filtered to stays a choice even with none of its accounts here, so the box says what it shows
  const chosenInstance = query.origin.startsWith("instance:") ? query.origin.slice("instance:".length) : null;
  const instances = useMemo(() => {
    const listed = remoteInstancesOf(users);
    return chosenInstance && !listed.includes(chosenInstance) ? [...listed, chosenInstance].sort() : listed;
  }, [users, chosenInstance]);
  const originOptions = useMemo<SelectOption<UserOrigin>[]>(
    () => [
      { value: "all", label: "All origins" },
      { value: "local", label: "This instance" },
      { value: "remote", label: "Other instances" },
      ...instances.map((instance) => ({ value: `instance:${instance}` as const, label: `From ${instance}` })),
    ],
    [instances],
  );
  const matching = useMemo(() => queryInstanceUsers(users, query), [users, query]);
  const shownUsers = matching.slice(0, shownCount);
  const detailUser = users.find((user) => user.id === detailId) ?? null;

  const canManageUser = (user: IAdminUserSummary) =>
    user.id !== currentUserId && (isAdmin || user.instanceRole !== "ADMIN");
  const selectableUsers = matching.filter(canManageUser);
  const selectedUsers = selectableUsers.filter((user) => selectedUserIds.includes(user.id));
  const visibleBatch = selectableUsers.slice(0, MAX_SELECTED);
  const allVisibleSelected = visibleBatch.length > 0 && visibleBatch.every((user) => selectedUserIds.includes(user.id));
  const userActionsDisabled = isLoading || mutatingUsers;

  // ADMIN is only ever handed out one account at a time, from its own page, after typing the name
  const bulkRoles = assignableRoles(selectedUsers, false);
  const effectiveBulkRole = bulkRoles.includes(bulkRole) ? bulkRole : (bulkRoles[0] ?? "USER");
  const selectionHasRemote = selectedUsers.some(isRemoteUser);
  const sortOptions = SORT_OPTIONS.filter((option) => isAdmin || !option.admin);

  // any change to what is listed starts the list over: the first page, nothing selected
  const updateQuery = (patch: Partial<InstanceUserQuery>) => {
    setQuery((current) => ({ ...current, ...patch }));
    setShownCount(PAGE_SIZE);
    setSelectedUserIds([]);
  };

  const replaceUser = async (updated: IAdminUser) => {
    setUsers((current) => current.map((user) => (user.id === updated.id ? { ...user, ...updated } : user)));
    await Promise.all([fetchUsers(false), onUsersChanged()]);
  };

  const handleUserAction = async () => {
    if (!userAction || mutatingUsers) return;
    setMutatingUsers(true);
    setUserActionError(null);
    const guids = userAction.users.map((user) => user.guid);
    try {
      if (userAction.kind === "delete") {
        const { deletedUserIds } =
          guids.length === 1 ? await api.admin.deleteUser(guids[0]) : await api.admin.deleteUsers(guids);
        setUsers((current) => current.filter((user) => !deletedUserIds.includes(user.id)));
        setDetailId((current) => (current !== null && deletedUserIds.includes(current) ? null : current));
        toast.success(`Deleted ${deletedUserIds.length} ${deletedUserIds.length === 1 ? "user" : "users"}`);
      } else {
        const { users: updated } = await api.admin.updateUserRoles(guids, userAction.role);
        setUsers((current) =>
          current.map((user) => {
            const next = updated.find((candidate) => candidate.id === user.id);
            return next ? { ...user, ...next } : user;
          }),
        );
        toast.success(
          `Changed ${updated.length} ${updated.length === 1 ? "user" : "users"} to ${INSTANCE_ROLE_LABELS[userAction.role].toLowerCase()}`,
        );
      }
      setSelectedUserIds([]);
      await Promise.all([fetchUsers(false), onUsersChanged()]);
    } catch (err) {
      setUserActionError(errorText(err, "Couldn't update the selected users."));
      // A server-side change can commit before session cleanup reports an error.
      await Promise.all([fetchUsers(false), onUsersChanged()]);
    } finally {
      setMutatingUsers(false);
    }
  };

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <h2 className="text-2xl font-bold text-foreground">Users</h2>
      <div className="rounded-lg border border-foreground/10 bg-foreground/5">
        <div className="flex flex-wrap items-center gap-2 border-b border-foreground/10 p-3">
          <Input
            type="search"
            value={query.search}
            onChange={(event) => updateQuery({ search: event.target.value })}
            disabled={userActionsDisabled}
            placeholder="Search by name or instance"
            aria-label="Search users by username, display name or instance"
            className="min-w-40 flex-1 basis-48"
          />
          <OptionSelect
            label="Show users with this role"
            value={query.role}
            options={ROLE_OPTIONS}
            disabled={userActionsDisabled}
            onChange={(role) => updateQuery({ role })}
          />
          <OptionSelect
            label="Show users from this origin"
            value={query.origin}
            options={originOptions}
            disabled={userActionsDisabled}
            onChange={(origin) => updateQuery({ origin })}
          />
          <OptionSelect
            label="Show users with bans or blocks"
            value={query.flag}
            options={FLAG_OPTIONS}
            disabled={userActionsDisabled}
            onChange={(flag) => updateQuery({ flag })}
          />
          <OptionSelect
            label="Sort users by"
            value={`${query.sort}:${query.direction}`}
            options={sortOptions}
            disabled={userActionsDisabled}
            onChange={(value) => {
              const next = SORT_OPTIONS.find((option) => option.value === value);
              if (next) updateQuery({ sort: next.sort, direction: next.direction });
            }}
          />
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-foreground/10 px-3 py-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              disabled={userActionsDisabled || visibleBatch.length === 0}
              onChange={(event) => setSelectedUserIds(event.target.checked ? visibleBatch.map((user) => user.id) : [])}
              className="size-4 accent-primary"
            />
            {selectableUsers.length > MAX_SELECTED ? "Select first 100 visible users" : "Select visible users"}
          </label>
          <span role="status" className="text-foreground/60">
            {selectedUsers.length} selected
          </span>
          {selectedUsers.length > 0 ? (
            <>
              <Button variant="ghost" size="sm" disabled={userActionsDisabled} onClick={() => setSelectedUserIds([])}>
                Clear selection
              </Button>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <OptionSelect
                  label="Role for selected users"
                  value={effectiveBulkRole}
                  options={bulkRoles.map((role) => ({ value: role, label: INSTANCE_ROLE_LABELS[role] }))}
                  disabled={userActionsDisabled}
                  onChange={setBulkRole}
                  className="h-8"
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={userActionsDisabled}
                  onClick={() => setUserAction({ kind: "role", users: selectedUsers, role: effectiveBulkRole })}>
                  Change selected roles
                </Button>
                {isAdmin ? (
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={userActionsDisabled || selectionHasRemote}
                    title={selectionHasRemote ? "Accounts from other instances can't be deleted here" : undefined}
                    onClick={() => setUserAction({ kind: "delete", users: selectedUsers })}>
                    <Trash2 size={14} /> Delete selected
                  </Button>
                ) : null}
              </div>
            </>
          ) : (
            <span className="ml-auto flex items-center gap-3 text-foreground/50">
              <span>
                {isLoading
                  ? ""
                  : matching.length === users.length
                    ? `${users.length} ${users.length === 1 ? "user" : "users"}`
                    : `${matching.length} of ${users.length} users`}
              </span>
              {isFiltered(query) ? (
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0"
                  disabled={userActionsDisabled}
                  onClick={() => updateQuery({ ...DEFAULT_USER_QUERY, sort: query.sort, direction: query.direction })}>
                  Clear filters
                </Button>
              ) : null}
            </span>
          )}
        </div>

        {selectionHasRemote || mutatingUsers || userActionError || error ? (
          <div className="space-y-1 border-b border-foreground/10 px-3 py-2 text-sm">
            {selectionHasRemote ? (
              <p className="text-xs text-foreground/60">
                The selection includes accounts from other instances: those can only be allowed or denied here.
              </p>
            ) : null}
            {mutatingUsers ? (
              <p role="status" className="text-foreground/60">
                Updating users...
              </p>
            ) : null}
            {userActionError ? (
              <p role="alert" className="text-destructive">
                {userActionError}
              </p>
            ) : null}
            {error ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
                <p>{error}</p>
                <Button variant="outline" size="sm" disabled={userActionsDisabled} onClick={() => void fetchUsers()}>
                  Refresh users
                </Button>
              </div>
            ) : null}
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
            <p className="text-foreground/40 text-sm tracking-wide">loading users...</p>
          </div>
        ) : matching.length === 0 ? (
          <div className="flex items-center justify-center py-12 text-foreground/60">
            <p>{users.length === 0 ? "no users found" : "no users match those filters"}</p>
          </div>
        ) : (
          <>
            <ul className="divide-y divide-foreground/10">
              {shownUsers.map((user) => {
                const lastSeen =
                  typeof user.lastSeenAt === "number" && !isRemoteUser(user)
                    ? describeRequestAge(new Date(user.lastSeenAt).toISOString())
                    : null;
                return (
                  <li key={user.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`Select ${user.username}`}
                      checked={selectedUsers.some((selected) => selected.id === user.id)}
                      disabled={
                        userActionsDisabled ||
                        !canManageUser(user) ||
                        (selectedUsers.length >= MAX_SELECTED && !selectedUserIds.includes(user.id))
                      }
                      onChange={(event) =>
                        setSelectedUserIds((current) =>
                          event.target.checked ? [...current, user.id] : current.filter((id) => id !== user.id),
                        )
                      }
                      className="size-4 shrink-0 accent-primary"
                    />
                    <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
                      <UserAvatar user={user} size="md" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <p className="break-words text-foreground font-semibold" title={user.username}>
                            {getUsername(user)}
                          </p>
                          <RolePill role={user.instanceRole} />
                          <OriginPill instance={user.instance} onClick={onOpenInstance} />
                        </div>
                        <p className="truncate text-xs text-foreground/50">
                          {user.displayName ? `${user.displayName} · ` : ""}
                          joined {new Date(user.createdAt).toLocaleDateString()}
                          {lastSeen ? ` · seen ${lastSeen}` : ""}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 text-xs">
                      <Count icon={Server} value={user.serverCount} label="servers" />
                      <Count icon={Gavel} value={user.banCount} label="server bans" warn />
                      <Count icon={UserX} value={user.blockedByCount} label="people blocking them" warn />
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Manage ${user.username}`}
                      onClick={() => setDetailId(user.id)}
                      disabled={userActionsDisabled}>
                      Manage
                    </Button>
                  </li>
                );
              })}
            </ul>
            {matching.length > shownUsers.length ? (
              <div className="flex justify-center border-t border-foreground/10 p-3">
                <Button variant="outline" size="sm" onClick={() => setShownCount((current) => current + PAGE_SIZE)}>
                  Show {Math.min(PAGE_SIZE, matching.length - shownUsers.length)} more (
                  {matching.length - shownUsers.length} left)
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>

      <IpBanUserDialog user={ipBanTarget} onOpenChange={(isOpen) => !isOpen && setIpBanTarget(null)} />
      <AdminUserDialog
        user={detailUser}
        isAdmin={isAdmin}
        currentUserId={currentUserId}
        onOpenChange={(isOpen) => !isOpen && setDetailId(null)}
        onUpdated={replaceUser}
        onRefresh={async () => {
          await Promise.all([fetchUsers(false), onUsersChanged()]);
        }}
        onDelete={(user) => setUserAction({ kind: "delete", users: [user] })}
        onIpBan={(user) => setIpBanTarget({ id: user.id, guid: user.guid, username: user.username })}
        onOpenInstance={onOpenInstance}
      />
      <ConfirmDialog
        open={userAction !== null}
        onOpenChange={(isOpen) => !isOpen && setUserAction(null)}
        title={
          userAction?.kind === "delete"
            ? `Delete ${userAction.users.length === 1 ? userAction.users[0].username : `${userAction.users.length} users`}?`
            : `Change ${userAction?.users.length ?? 0} selected users' roles?`
        }
        description={
          userAction?.kind === "delete"
            ? "These accounts will be permanently deleted and signed out. This can't be undone. Users who own a server must transfer ownership first."
            : `Set the selected accounts to ${INSTANCE_ROLE_LABELS[userAction?.kind === "role" ? userAction.role : "USER"].toLowerCase()}? This changes their access across the instance.`
        }
        confirmText={userAction?.kind === "delete" ? "Delete permanently" : "Change roles"}
        onConfirm={() => void handleUserAction()}
      />
    </div>
  );
}
