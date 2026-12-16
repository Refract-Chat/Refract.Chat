import { useEffect, useMemo, useState } from "react";
import { OptionTab, OptionTabList } from "../ui/option-tabs";
import { ArrowLeft, Crown, Lock, Trash2, Users } from "lucide-react";
import { toast } from "sonner";

import { IServerRole, MAX_NAME_LENGTH } from "@refract-chat/sdk";

import { useRoleAuthority } from "../../hooks/useRoleAuthority";
import { useServerMemberList } from "../../hooks/useServers";
import { useUserLookup } from "../../hooks/useUsers";
import { serverActions } from "../../lib/serverActions";
import {
  SYSTEM_ROLE_BLURBS,
  channelFlags,
  describeRoleError,
  memberName,
  roleMasks,
  serverFlags,
} from "../../lib/roles";

import { PermissionMatrix, PermissionMasks } from "./PermissionMatrix";
import { ConfirmDialog } from "../ConfirmDialog";
import { UserAvatar } from "../UserAvatar";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SlushBucket } from "../ui/slush-bucket";
import { useCurrentServer } from "../../hooks/useSelection";
import { usePermissions } from "../../hooks/usePermissions";
import { InfoHint } from "../ui/info-hint";

type EditorTab = "display" | "permissions" | "members";

interface RoleEditorProps {
  /** the role to edit; undefined to create one */
  role?: IServerRole;
  onClose: () => void;
  /** a new role was saved: carry on editing it */
  onCreated: (role: IServerRole) => void;
}

const DEFAULT_COLOR = "#99aab5";

/**
 * Edit one role: its name and colour, what it allows, and who holds it.
 *
 * Name, colour and permissions save together; the member list saves on its
 * own, since it changes people rather than the role.
 */
export function RoleEditor({ role, onClose, onCreated }: RoleEditorProps) {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const authority = useRoleAuthority();

  const isNew = !role;
  const isOwnerRole = role?.systemKey === "owner";
  const isDefaultRole = !!role && currentServer?.defaultRoleId === role.id;

  const canEdit = isNew
    ? hasServerPermission("create_roles")
    : isOwnerRole
      ? authority.canManageEveryRole
      : hasServerPermission("update_roles") && authority.canManageRole(role);
  const canDelete =
    !isNew && !isOwnerRole && !isDefaultRole && hasServerPermission("delete_roles") && authority.canManageRole(role);

  // a role may have no colour at all; a new one starts with the default
  const savedColor = role ? (role.color ?? null) : DEFAULT_COLOR;

  const [tab, setTab] = useState<EditorTab>("permissions");
  const [name, setName] = useState(role?.name ?? "");
  const [color, setColor] = useState<string | null>(savedColor);
  const savedMasks = useMemo(() => roleMasks(role), [role]);
  const [masks, setMasks] = useState<PermissionMasks>(savedMasks);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // a different role, or the same one refreshed from the server
  useEffect(() => {
    setName(role?.name ?? "");
    setColor(role ? (role.color ?? null) : DEFAULT_COLOR);
    setMasks(roleMasks(role));
  }, [role]);

  const dirty =
    name.trim() !== (role?.name ?? "") ||
    color !== savedColor ||
    masks.server !== savedMasks.server ||
    masks.channel !== savedMasks.channel;

  const reset = () => {
    setName(role?.name ?? "");
    setColor(savedColor);
    setMasks(savedMasks);
  };

  const save = async () => {
    if (!name.trim()) {
      setTab("display");
      toast.error("Give the role a name first.");
      return;
    }

    setIsSaving(true);
    try {
      if (!currentServer) return;
      if (isNew) {
        const created = await serverActions.createRole(currentServer.id, {
          name: name.trim(),
          color,
          permissions: serverFlags(masks.server),
          defaultChannelPermissions: channelFlags(masks.channel),
        });
        if (created) {
          toast.success(`Created ${created.name}`);
          onCreated(created);
        }
      } else if (isOwnerRole) {
        // the owner role's permissions are fixed
        await serverActions.updateRole(currentServer.id, role.id, { name: name.trim(), color });
        toast.success("Saved");
      } else {
        await serverActions.updateRole(currentServer.id, role.id, {
          name: name.trim(),
          color,
          permissions: serverFlags(masks.server),
          defaultChannelPermissions: channelFlags(masks.channel),
        });
        toast.success("Saved");
      }
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't save the role."));
    } finally {
      setIsSaving(false);
    }
  };

  const remove = async () => {
    if (!role || !currentServer) return;
    try {
      await serverActions.deleteRole(currentServer.id, role.id);
      toast.success(`Deleted ${role.name}`);
      onClose();
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't delete the role."));
    }
  };

  const tabs: { id: EditorTab; label: string; disabled?: boolean }[] = [
    { id: "display", label: "Display" },
    { id: "permissions", label: "Permissions" },
    { id: "members", label: "Members", disabled: isNew },
  ];

  return (
    <div className="space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-300">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-md text-foreground/60 hover:text-foreground hover:bg-foreground/10 transition-colors"
          aria-label="Back to roles">
          <ArrowLeft size={18} />
        </button>
        <span className="w-3.5 h-3.5 rounded-full shrink-0" style={{ backgroundColor: color || DEFAULT_COLOR }} />
        <h3 className="text-lg font-semibold text-foreground truncate">{name.trim() || "New role"}</h3>
        {isOwnerRole ? <Crown size={16} className="text-yellow-400 shrink-0" aria-label="Owner role" /> : null}
        {role?.systemKey ? (
          <>
            <span className="text-[10px] uppercase tracking-wider font-semibold text-foreground/50 border border-foreground/15 rounded px-1.5 py-0.5">
              Standard
            </span>
            <InfoHint className="ml-0" label="About this standard role">
              {SYSTEM_ROLE_BLURBS[role.systemKey]}
            </InfoHint>
          </>
        ) : null}
        {isDefaultRole ? (
          <span className="text-[10px] uppercase tracking-wider font-semibold text-indigo-300 border border-indigo-400/30 rounded px-1.5 py-0.5">
            Default
          </span>
        ) : null}
        <div className="flex-1" />
        {canDelete ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setConfirmDelete(true)}
            className="text-xs text-red-400 hover:text-red-300 hover:bg-red-500/10">
            <Trash2 size={14} /> Delete
          </Button>
        ) : null}
      </div>

      {!canEdit ? (
        <Alert className="bg-foreground/5 border-foreground/10 text-foreground/90">
          <Lock className="text-foreground/70" />
          <AlertTitle>Read only</AlertTitle>
          <AlertDescription>
            {isOwnerRole
              ? "Only the owner can rename the owner role, and its permissions never change."
              : "You can only change roles below your own highest role, and need the Edit roles permission."}
          </AlertDescription>
        </Alert>
      ) : null}

      <OptionTabList aria-label="Role settings">
        {tabs.map((entry) => (
          <OptionTab
            key={entry.id}
            selected={tab === entry.id}
            disabled={entry.disabled}
            title={entry.disabled ? "Save the role first" : undefined}
            onClick={() => setTab(entry.id)}>
            {entry.label}
          </OptionTab>
        ))}
      </OptionTabList>

      {tab === "display" ? (
        <div className="space-y-5">
          <div className="space-y-2">
            <label htmlFor="role-name" className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
              Role name
            </label>
            <Input
              id="role-name"
              value={name}
              maxLength={MAX_NAME_LENGTH}
              disabled={!canEdit}
              onChange={(event) => setName(event.target.value)}
              placeholder="New role"
              className="bg-foreground/5 border-foreground/10 text-foreground placeholder:text-foreground/30"
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="role-color" className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
              Colour
            </label>
            <div className="flex gap-2 items-center">
              <input
                id="role-color"
                type="color"
                value={color || DEFAULT_COLOR}
                disabled={!canEdit}
                onChange={(event) => setColor(event.target.value)}
                className="h-10 w-16 p-0 border-0 rounded overflow-hidden cursor-pointer disabled:cursor-not-allowed"
              />
              <span className="text-sm font-mono text-foreground/60">{color || DEFAULT_COLOR}</span>
            </div>
          </div>
        </div>
      ) : null}

      {tab === "permissions" ? (
        isOwnerRole ? (
          <p className="text-sm text-foreground/60">
            The owner always has every permission, in every channel. This cannot be changed.
          </p>
        ) : (
          <PermissionMatrix
            value={masks}
            onChange={setMasks}
            saved={savedMasks}
            grantable={{ server: authority.grantableServerMask, channel: authority.grantableChannelMask }}
            disabled={!canEdit}
          />
        )
      ) : null}

      {tab === "members" && role ? <RoleMembersPanel role={role} /> : null}

      {tab !== "members" && (dirty || isNew) && canEdit ? (
        <div className="sticky bottom-0 -mx-2 px-2 py-3 bg-card/90 glass-surface border-t border-foreground/10 flex items-center justify-end gap-2">
          <span className="text-xs text-foreground/50 mr-auto">{isNew ? "New role" : "Unsaved changes"}</span>
          {!isNew ? (
            <Button size="sm" variant="ghost" onClick={reset} disabled={isSaving} className="text-xs">
              Reset
            </Button>
          ) : null}
          <Button
            size="sm"
            onClick={save}
            disabled={isSaving || !name.trim()}
            className="text-xs bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
            {isSaving ? "Saving..." : isNew ? "Create role" : "Save changes"}
          </Button>
        </div>
      ) : null}

      {role ? (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={`Delete ${role.name}?`}
          description="Everyone with this role loses it, and it comes off every channel's access list. This cannot be undone."
          onConfirm={remove}
          confirmText="Delete Role"
        />
      ) : null}
    </div>
  );
}

/** who holds a role, as a slush bucket of the server's members */
function RoleMembersPanel({ role }: { role: IServerRole }) {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const authority = useRoleAuthority();
  const members = useServerMemberList(currentServer?.id);
  const { getUser } = useUserLookup();

  const holders = useMemo(
    () =>
      members
        .filter((member) => (member.roles ?? []).some((memberRole) => memberRole.id === role.id))
        .map((member) => member.userId),
    [members, role.id],
  );
  const [draft, setDraft] = useState<number[]>(holders);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => setDraft(holders), [holders]);

  const isOwnerRole = role.systemKey === "owner";
  const canAssign = !isOwnerRole && hasServerPermission("assign_roles") && authority.canManageRole(role);
  const canAdd = canAssign && authority.canAssignRole(role);

  const added = draft.filter((id) => !holders.includes(id));
  const removed = holders.filter((id) => !draft.includes(id));
  const dirty = added.length + removed.length > 0;

  const items = useMemo(
    () =>
      members
        .map((member) => ({ ...member, user: getUser(member.userId) }))
        .map((member) => ({
          id: member.userId,
          label: memberName(member, member.user),
          locked: !!member.user?.isBot || (!holders.includes(member.userId) && !canAdd),
          lockedReason: member.user?.isBot
            ? "Manage bot roles in Server Settings → Bots"
            : "You can only grant permissions you have yourself",
          description: member.nickname ? member.user?.username : undefined,
          leading: (
            <UserAvatar
              user={member.user}
              userId={member.userId}
              size="sm"
              className="shrink-0"
              avatarClassName="h-6 w-6"
              fallbackClassName="text-[10px]"
            />
          ),
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [members, getUser, holders, canAdd],
  );

  const save = async () => {
    setIsSaving(true);
    try {
      if (!currentServer) return;
      // the list replaces the role's holders, so it is sent only once everyone in it is known
      const people = draft.flatMap((id) => getUser(id) ?? []);
      if (people.length !== draft.length) throw new Error("Some members are still loading. Try again.");
      await serverActions.setRoleMembers(currentServer.id, role.id, people);
      toast.success(`Updated who has ${role.name}`);
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't update the role's members."));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {isOwnerRole ? (
        <Alert className="bg-foreground/5 border-foreground/10 text-foreground/90">
          <Crown className="text-yellow-400" />
          <AlertTitle>Held by the server's creator</AlertTitle>
          <AlertDescription>The owner role follows ownership and cannot be given to anyone else.</AlertDescription>
        </Alert>
      ) : !canAssign ? (
        <Alert className="bg-foreground/5 border-foreground/10 text-foreground/90">
          <Lock className="text-foreground/70" />
          <AlertTitle>Read only</AlertTitle>
          <AlertDescription>
            You need the Assign roles permission, and can only hand out roles below your own.
          </AlertDescription>
        </Alert>
      ) : !canAdd ? (
        <p className="text-sm text-foreground/60">
          You can remove this role from members, but cannot give it to anyone because it grants permissions you do not
          have.
        </p>
      ) : (
        <p className="text-sm text-foreground/60 flex items-center gap-2">
          <Users size={14} /> Move members across to give them this role, or back to take it away.
        </p>
      )}

      <SlushBucket
        items={items}
        value={draft}
        onChange={setDraft}
        availableLabel="Members"
        selectedLabel={`Have ${role.name}`}
        emptyAvailable="Everyone has this role"
        emptySelected="Nobody has this role yet"
        disabled={!canAssign}
      />

      {dirty ? (
        <div className="flex items-center justify-end gap-2">
          <span className="text-xs text-foreground/50 mr-auto">
            {added.length ? `${added.length} to add` : ""}
            {added.length && removed.length ? ", " : ""}
            {removed.length ? `${removed.length} to remove` : ""}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setDraft(holders)} disabled={isSaving} className="text-xs">
            Reset
          </Button>
          <Button
            size="sm"
            onClick={save}
            disabled={isSaving}
            className="text-xs bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
            {isSaving ? "Saving..." : "Save members"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
