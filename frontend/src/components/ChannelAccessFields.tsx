import { useMemo } from "react";
import { AlertTriangle, Lock } from "lucide-react";

import { expandServerPermissions, parsePermissionMask, serverPermissions } from "@refract-chat/sdk";

import { useCurrentUser } from "../hooks/useCurrentUser";
import { useRoleAuthority } from "../hooks/useRoleAuthority";
import { useServerMember, useServerRoles } from "../hooks/useServers";

import { SlushBucket } from "./ui/slush-bucket";
import { Switch } from "./ui/switch";
import { useCurrentServer } from "../hooks/useSelection";
import { usePermissions } from "../hooks/usePermissions";

interface ChannelAccessFieldsProps {
  isPrivate: boolean;
  onPrivateChange: (isPrivate: boolean) => void;
  roleIds: number[];
  onRoleIdsChange: (roleIds: number[]) => void;
}

const isAdminRole = (role: { serverPermissionMask?: string; systemKey?: string | null }) =>
  role.systemKey === "owner" ||
  (expandServerPermissions(parsePermissionMask(role.serverPermissionMask)) & serverPermissions.server_admin) !== 0n;

/**
 * Whether a channel is private, and which roles can see it if so.
 *
 * Choosing who can see a channel hands out access, so it needs the Edit roles
 * permission; without it the switch is shown but locked.
 */
export function ChannelAccessFields({
  isPrivate,
  onPrivateChange,
  roleIds,
  onRoleIdsChange,
}: ChannelAccessFieldsProps) {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const roles = useServerRoles(currentServer?.id);
  const currentUser = useCurrentUser();
  const myRoles = useServerMember(currentServer?.id, currentUser?.id)?.roles ?? [];
  const authority = useRoleAuthority();

  const canChooseAccess = hasServerPermission("update_roles");

  // admins and the owner see every channel, so listing them would only mislead
  const listedRoles = useMemo(() => roles.filter((role) => !isAdminRole(role)), [roles]);

  const items = useMemo(
    () =>
      listedRoles.map((role) => ({
        id: role.id,
        label: role.name,
        leading: (
          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: role.color || "#99aab5" }} />
        ),
        locked: !authority.canChangeChannelAccessFor(role),
        lockedReason: "You cannot change access for roles above your own",
      })),
    [listedRoles, authority],
  );

  // would the person setting this up lose sight of the channel themselves?
  const locksMeOut =
    isPrivate &&
    !authority.canManageEveryRole &&
    !myRoles.some(isAdminRole) &&
    !myRoles.some((role) => roleIds.includes(role.id));

  return (
    <div className="space-y-3">
      <label className="flex items-start justify-between gap-4 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <Lock size={14} className="text-foreground/60" /> Private channel
          </span>
          <span className="block text-xs text-foreground/50 mt-0.5">
            Only the roles you choose can see it. Admins and the owner always can.
          </span>
          {!canChooseAccess ? (
            <span className="block text-xs text-foreground/40 mt-1">
              You need the Edit roles permission to choose who can see a channel.
            </span>
          ) : null}
        </span>
        <Switch
          checked={isPrivate}
          onCheckedChange={onPrivateChange}
          disabled={!canChooseAccess}
          aria-label="Private channel"
        />
      </label>

      {isPrivate ? (
        <>
          <SlushBucket
            items={items}
            value={roleIds.filter((id) => listedRoles.some((role) => role.id === id))}
            onChange={onRoleIdsChange}
            availableLabel="Roles"
            selectedLabel="Can see it"
            emptySelected="Only admins and the owner"
            disabled={!canChooseAccess}
          />
          <p className="text-xs text-foreground/50">
            Newly added roles can view channels and add reactions. Other permissions use the role's defaults and any
            overrides below.
          </p>
          {locksMeOut ? (
            <p className="flex items-center gap-1.5 text-xs text-amber-400">
              <AlertTriangle size={13} /> None of your roles are on the list, so you won't see this channel either.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
