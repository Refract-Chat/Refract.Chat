import { useEffect, useState } from "react";
import { ChevronRight, Crown, GripVertical, Lock } from "lucide-react";
import { DragDropContext, Draggable, DropResult, Droppable } from "@hello-pangea/dnd";
import { toast } from "sonner";

import { IServerRole } from "@refract-chat/sdk";

import { useRoleAuthority } from "../../hooks/useRoleAuthority";
import { useServerMemberList, useServerRoles } from "../../hooks/useServers";
import { describeRoleError } from "../../lib/roles";
import { serverActions } from "../../lib/serverActions";

import { RoleEditor } from "./RoleEditor";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { cn } from "../ui/utils";
import { useCurrentServer } from "../../hooks/useSelection";
import { usePermissions } from "../../hooks/usePermissions";
import { InfoHint } from "../ui/info-hint";

/**
 * The server's roles, most authority first. Drag to reorder (roles below your
 * own only; the owner role stays on top), or open one to edit what it allows
 * and who holds it.
 */
export function ServerRolesTab() {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const roles = useServerRoles(currentServer?.id);
  const authority = useRoleAuthority();

  const [editing, setEditing] = useState<{ roleId: number | null } | null>(null);
  const [draftRoles, setDraftRoles] = useState<readonly IServerRole[]>(roles);
  const [isSavingOrder, setIsSavingOrder] = useState(false);

  useEffect(() => setDraftRoles(roles), [roles]);

  // read the role from the list each render, so saved changes show up
  const editingRole = editing?.roleId != null ? roles.find((candidate) => candidate.id === editing.roleId) : undefined;
  const editingVanished = editing?.roleId != null && !editingRole;

  // deleted, perhaps by someone else
  useEffect(() => {
    if (editingVanished) setEditing(null);
  }, [editingVanished]);

  const canCreate = hasServerPermission("create_roles");
  const canReorder = hasServerPermission("update_roles");
  const members = useServerMemberList(currentServer?.id);

  if (editing && !editingVanished) {
    const role = editingRole;
    return (
      <RoleEditor
        key={editing.roleId ?? "new"}
        role={role}
        onClose={() => setEditing(null)}
        onCreated={(created) => setEditing({ roleId: created.id })}
      />
    );
  }

  const canDrag = (role: IServerRole) => canReorder && authority.canManageRole(role);

  const handleDragEnd = ({ source, destination }: DropResult) => {
    if (!destination || source.index === destination.index) return;
    const next = Array.from(draftRoles);
    const [moved] = next.splice(source.index, 1);
    next.splice(destination.index, 0, moved);
    setDraftRoles(next);
  };

  const orderChanged = draftRoles.map((role) => role.id).join() !== roles.map((role) => role.id).join();

  // the same rules the server applies: the top role stays put, and below the
  // owner a role only moves within the part of the list under the mover's own
  const orderProblem = (() => {
    if (!orderChanged) return null;
    if (draftRoles[0]?.id !== roles[0]?.id) return "The owner role always stays at the top.";
    if (authority.canManageEveryRole) return null;
    const outOfReach = draftRoles.some(
      (role, index) =>
        role.position !== index && (index <= authority.highestPosition || role.position <= authority.highestPosition),
    );
    return outOfReach ? "You can only reorder roles below your own highest role." : null;
  })();

  const saveOrder = async () => {
    setIsSavingOrder(true);
    try {
      const updates = draftRoles
        .map((role, index) => ({ roleId: role.id, position: index, previous: role.position }))
        .filter((update) => update.position === 0 || update.position !== update.previous)
        .map(({ roleId, position }) => ({ roleId, position }));
      if (updates.length > 0 && currentServer) await serverActions.updateRolePositions(currentServer.id, updates);
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't save the new order."));
      setDraftRoles(roles);
    } finally {
      setIsSavingOrder(false);
    }
  };

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center">
          <h3 className="text-sm font-medium text-foreground">Roles</h3>
          <InfoHint>
            Roles decide what members can see and do. Nothing is allowed unless a role allows it. Higher roles manage
            the ones below them.
          </InfoHint>
        </div>
        <Button
          size="sm"
          onClick={() => setEditing({ roleId: null })}
          disabled={!canCreate}
          className="text-xs shrink-0 bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
          Create Role
        </Button>
      </div>

      {!canCreate && !canReorder ? (
        <Alert className="bg-foreground/5 border-foreground/10 text-foreground/90">
          <Lock className="text-foreground/70" />
          <AlertTitle>Read only</AlertTitle>
          <AlertDescription>You can look at roles, but need role permissions to change them.</AlertDescription>
        </Alert>
      ) : null}

      <DragDropContext onDragEnd={handleDragEnd}>
        <Droppable droppableId="roles-list">
          {(provided) => (
            <div className="space-y-2" ref={provided.innerRef} {...provided.droppableProps}>
              {draftRoles.map((role, index) => {
                const memberCount = members.filter((member) =>
                  (member.roles ?? []).some((memberRole) => memberRole.id === role.id),
                ).length;
                const draggable = canDrag(role);
                const manageable = authority.canManageRole(role);
                const isDefault = currentServer?.defaultRoleId === role.id;

                return (
                  <Draggable key={role.id} draggableId={`role-${role.id}`} index={index} isDragDisabled={!draggable}>
                    {(dragProvided, snapshot) => (
                      <div
                        ref={dragProvided.innerRef}
                        {...dragProvided.draggableProps}
                        style={{ ...dragProvided.draggableProps.style, userSelect: "none" }}
                        className={cn(
                          "flex items-center gap-3 p-3 bg-foreground/5 rounded-lg border border-foreground/5 hover:border-foreground/15 transition-colors",
                          snapshot.isDragging && "border-foreground/25 shadow-lg",
                        )}>
                        <div
                          {...dragProvided.dragHandleProps}
                          aria-label={draggable ? `Reorder ${role.name}` : undefined}
                          className={cn(
                            "text-foreground/40",
                            draggable ? "cursor-grab active:cursor-grabbing hover:text-foreground/70" : "opacity-30",
                          )}>
                          <GripVertical size={16} />
                        </div>

                        <button
                          type="button"
                          onClick={() => setEditing({ roleId: role.id })}
                          className="flex-1 min-w-0 flex items-center gap-3 text-left">
                          <span
                            className="w-3 h-3 rounded-full shrink-0"
                            style={{ backgroundColor: role.color || "#99aab5" }}
                          />
                          <span className="text-foreground font-medium truncate">{role.name}</span>
                          {role.systemKey === "owner" ? (
                            <Crown size={13} className="text-yellow-400 shrink-0" aria-label="Owner role" />
                          ) : null}
                          {isDefault ? (
                            <span className="text-[10px] uppercase tracking-wider font-semibold text-indigo-300 shrink-0">
                              Default
                            </span>
                          ) : null}
                          {!manageable && role.systemKey !== "owner" ? (
                            <Lock size={12} className="text-foreground/35 shrink-0" aria-label="Above your role" />
                          ) : null}
                          <span className="text-xs text-foreground/40 ml-auto shrink-0">
                            {memberCount} {memberCount === 1 ? "member" : "members"}
                          </span>
                          <ChevronRight size={16} className="text-foreground/30 shrink-0" />
                        </button>
                      </div>
                    )}
                  </Draggable>
                );
              })}
              {provided.placeholder}
            </div>
          )}
        </Droppable>
      </DragDropContext>

      {orderChanged ? (
        <div className="pt-2 border-t border-foreground/10 flex items-center justify-end gap-2">
          {orderProblem ? <span className="text-xs text-red-400 mr-auto">{orderProblem}</span> : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDraftRoles(roles)}
            disabled={isSavingOrder}
            className="text-xs text-foreground/60 hover:text-foreground">
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={saveOrder}
            disabled={isSavingOrder || !!orderProblem}
            className="text-xs bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
            {isSavingOrder ? "Saving..." : "Save Order"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
