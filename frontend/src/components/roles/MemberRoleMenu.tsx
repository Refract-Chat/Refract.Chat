import { useRef, useState } from "react";
import { Shield } from "lucide-react";
import { toast } from "sonner";
import { useRoleAuthority } from "../../hooks/useRoleAuthority";
import { useServerMember, useServerRoles } from "../../hooks/useServers";
import { useUser } from "../../hooks/useUsers";
import type { Person } from "../../lib/conversationActions";
import { serverActions } from "../../lib/serverActions";
import { describeRoleError } from "../../lib/roles";
import {
  ContextMenuCheckboxItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "../ui/context-menu";
import { useCurrentServer } from "../../hooks/useSelection";
import { usePermissions } from "../../hooks/usePermissions";

/** Independent checked roles: a member may hold more than one role. */
export function MemberRoleMenu({ serverId, member: person }: { serverId: number; member: Person }) {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const roles = useServerRoles(serverId);
  const member = useServerMember(serverId, person.id);
  const user = useUser(person.id);
  const authority = useRoleAuthority();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  if (currentServer?.id !== serverId || !member || user?.isBot || !hasServerPermission("assign_roles")) return null;
  const held = new Set(member.roles?.map((role) => role.id));
  const toggle = async (roleId: number, checked: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      await serverActions.toggleMemberRole(serverId, person, roleId, checked);
    } catch (error) {
      toast.error(describeRoleError(error, "Could not change this member's role."));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <Shield size={16} />
        Roles
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-56 max-h-80 overflow-y-auto" aria-label="Member roles">
        {[...roles]
          .sort((a, b) => a.position - b.position)
          .map((role) => (
            <ContextMenuCheckboxItem
              key={role.id}
              checked={held.has(role.id)}
              disabled={saving || !(held.has(role.id) ? authority.canManageRole(role) : authority.canAssignRole(role))}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) => void toggle(role.id, checked === true)}>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: role.color ?? "#99aab5" }} />
              {role.name}
            </ContextMenuCheckboxItem>
          ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}
