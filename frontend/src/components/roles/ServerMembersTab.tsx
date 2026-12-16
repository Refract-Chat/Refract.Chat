import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChevronRight, Crown, Lock, Search } from "lucide-react";
import { toast } from "sonner";

import { useRoleAuthority } from "../../hooks/useRoleAuthority";
import { useServerMemberList, useServerRoles } from "../../hooks/useServers";
import { useUserLookup, type KnownUser } from "../../hooks/useUsers";
import { describeRoleError, memberName } from "../../lib/roles";
import { serverActions } from "../../lib/serverActions";
import type { ServerMember } from "../../lib/stores/serverMemberStore";

import { UserAvatar } from "../UserAvatar";
import { BotBadge } from "../BotBadge";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { SlushBucket } from "../ui/slush-bucket";
import { useCurrentServer } from "../../hooks/useSelection";
import { usePermissions } from "../../hooks/usePermissions";

/** a member, with their record from lib/stores/userStore */
type ListedMember = ServerMember & { user: KnownUser | undefined };

/**
 * The server's members and their roles. Open one to change their roles with a
 * slush bucket: roles they could have on one side, roles they hold on the other.
 */
export function ServerMembersTab() {
  const currentServer = useCurrentServer();
  const rows = useServerMemberList(currentServer?.id);
  const { getUser } = useUserLookup();
  const [openUserId, setOpenUserId] = useState<number | null>(null);
  const [filter, setFilter] = useState("");

  const members = useMemo(
    () =>
      rows
        .map((row): ListedMember => ({ ...row, user: getUser(row.userId) }))
        .sort((a, b) => memberName(a, a.user).localeCompare(memberName(b, b.user))),
    [rows, getUser],
  );
  const open = members.find((member) => member.userId === openUserId);

  if (open) return <MemberRolesEditor member={open} onClose={() => setOpenUserId(null)} />;

  const query = filter.trim().toLowerCase();
  const shown = query
    ? members.filter(
        (member) =>
          memberName(member, member.user).toLowerCase().includes(query) ||
          member.user?.username?.toLowerCase().includes(query),
      )
    : members;

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex items-center justify-between gap-4">
        <p className="text-foreground/60 text-sm">Pick a member to change their roles.</p>
        <span className="text-xs text-foreground/40 shrink-0">{members.length} members</span>
      </div>

      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-foreground/40" />
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Find a member"
          aria-label="Find a member"
          className="w-full h-9 rounded-md bg-foreground/5 border border-foreground/10 pl-9 pr-3 text-sm text-foreground placeholder:text-foreground/30 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
        />
      </div>

      <div className="space-y-2">
        {shown.map((member) => (
          <button
            key={member.userId}
            type="button"
            onClick={() => setOpenUserId(member.userId)}
            className="w-full flex items-center gap-3 p-3 bg-foreground/5 rounded-lg border border-foreground/5 hover:border-foreground/15 transition-colors text-left">
            <UserAvatar user={member.user} userId={member.userId} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-foreground font-medium text-sm truncate">
                {memberName(member, member.user)}
                <BotBadge isBot={member.user?.isBot} />
                {currentServer?.createdBy === member.userId ? (
                  <Crown size={12} className="text-yellow-400 shrink-0" aria-label="Owner" />
                ) : null}
              </span>
              <span className="flex flex-wrap gap-1 mt-1">
                {[...(member.roles ?? [])]
                  .sort((a, b) => a.position - b.position)
                  .map((role) => (
                    <span
                      key={role.id}
                      className="text-[10px] px-1.5 py-0.5 rounded border border-foreground/10 text-foreground/75 inline-flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: role.color || "#99aab5" }} />
                      {role.name}
                    </span>
                  ))}
                {(member.roles ?? []).length === 0 ? (
                  <span className="text-[10px] text-foreground/40">No roles - can see nothing</span>
                ) : null}
              </span>
            </span>
            <ChevronRight size={16} className="text-foreground/30 shrink-0" />
          </button>
        ))}
        {shown.length === 0 ? <p className="text-sm text-foreground/40 text-center py-6">No members match.</p> : null}
      </div>
    </div>
  );
}

function MemberRolesEditor({ member, onClose }: { member: ListedMember; onClose: () => void }) {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const roles = useServerRoles(currentServer?.id);
  const authority = useRoleAuthority();

  const held = useMemo(() => (member.roles ?? []).map((role) => role.id), [member.roles]);
  const [draft, setDraft] = useState<number[]>(held);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => setDraft(held), [held]);

  const canAssign = !member.user?.isBot && hasServerPermission("assign_roles");

  const items = useMemo(
    () =>
      roles.map((role) => {
        const canManage = authority.canManageRole(role);
        const locked = !canManage || (!held.includes(role.id) && !authority.canAssignRole(role));
        return {
          id: role.id,
          label: role.name,
          leading: (
            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: role.color || "#99aab5" }} />
          ),
          locked,
          lockedReason:
            role.systemKey === "owner"
              ? "The owner role follows server ownership"
              : !canManage
                ? "You can only manage roles below your own"
                : "You can only grant permissions you have yourself",
        };
      }),
    [roles, authority, held],
  );

  const added = draft.filter((id) => !held.includes(id));
  const removed = held.filter((id) => !draft.includes(id));
  const dirty = added.length + removed.length > 0;

  const save = async () => {
    setIsSaving(true);
    try {
      if (!currentServer || !member.user) return;
      await serverActions.setMemberRoles(currentServer.id, member.user, draft);
      toast.success(`Updated ${memberName(member, member.user)}'s roles`);
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't update their roles."));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-300">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-md text-foreground/60 hover:text-foreground hover:bg-foreground/10 transition-colors"
          aria-label="Back to members">
          <ArrowLeft size={18} />
        </button>
        <UserAvatar user={member.user} userId={member.userId} size="sm" />
        <h3 className="text-lg font-semibold text-foreground truncate">{memberName(member, member.user)}</h3>
      </div>

      {!canAssign ? (
        <Alert className="bg-foreground/5 border-foreground/10 text-foreground/90">
          <Lock className="text-foreground/70" />
          <AlertTitle>Read only</AlertTitle>
          <AlertDescription>
            {member.user?.isBot
              ? "Manage this bot's roles and privileges in Server Settings → Bots."
              : "You need the Assign roles permission to change someone's roles."}
          </AlertDescription>
        </Alert>
      ) : (
        <p className="text-sm text-foreground/60">
          Move roles across to give them to {memberName(member, member.user)}, or back to take them away. A member with
          no roles can see nothing in the server.
        </p>
      )}

      <SlushBucket
        items={items}
        value={draft}
        onChange={setDraft}
        availableLabel="Roles"
        selectedLabel="Has"
        emptyAvailable="They have every role"
        emptySelected="No roles"
        disabled={!canAssign}
      />

      {dirty ? (
        <div className="flex items-center justify-end gap-2">
          <span className="text-xs text-foreground/50 mr-auto">
            {added.length ? `${added.length} to add` : ""}
            {added.length && removed.length ? ", " : ""}
            {removed.length ? `${removed.length} to remove` : ""}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setDraft(held)} disabled={isSaving} className="text-xs">
            Reset
          </Button>
          <Button
            size="sm"
            onClick={save}
            disabled={isSaving}
            className="text-xs bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
            {isSaving ? "Saving..." : "Save roles"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
