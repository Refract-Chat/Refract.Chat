import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Lock, Minus, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import {
  ChannelType,
  api,
  ChannelPermission,
  IChannel,
  IChannelCategory,
  IChannelRoleOverride,
  IServerRole,
  channelPermissionLabel,
  channelPermissions,
  channelPermissionsFor,
  expandServerPermissions,
  parsePermissionMask,
  serverPermissions,
} from "@refract-chat/sdk";

import { useRoleAuthority } from "../../hooks/useRoleAuthority";
import { useServerRoles } from "../../hooks/useServers";
import { channelFlags, describeRoleError } from "../../lib/roles";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { cn } from "../ui/utils";
import { channelActions } from "../../lib/channelActions";
import { usePermissions } from "../../hooks/usePermissions";

type OverrideState = "allow" | "inherit" | "deny";

interface Masks {
  allow: bigint;
  deny: bigint;
}

const EMPTY: Masks = { allow: 0n, deny: 0n };

/** whose overrides these are: one channel's, or a category's that its synced channels follow */
export type OverrideTarget = { kind: "channel"; channel: IChannel } | { kind: "category"; category: IChannelCategory };

const isAdminRole = (role: IServerRole) =>
  role.systemKey === "owner" ||
  (expandServerPermissions(parsePermissionMask(role.serverPermissionMask)) & serverPermissions.server_admin) !== 0n;

const stateOf = (masks: Masks, permission: ChannelPermission): OverrideState => {
  const bit = channelPermissions[permission];
  if ((masks.deny & bit) === bit) return "deny";
  if ((masks.allow & bit) === bit) return "allow";
  return "inherit";
};

const withState = (masks: Masks, permission: ChannelPermission, state: OverrideState): Masks => {
  const bit = channelPermissions[permission];
  return {
    allow: state === "allow" ? masks.allow | bit : masks.allow & ~bit,
    deny: state === "deny" ? masks.deny | bit : masks.deny & ~bit,
  };
};

const toMasks = (override: IChannelRoleOverride | undefined): Masks =>
  override
    ? {
        allow: parsePermissionMask(override.allowPermissionMask),
        deny: parsePermissionMask(override.denyPermissionMask),
      }
    : EMPTY;

/**
 * What each role may do in one channel, beyond its defaults: allow a
 * permission the role does not have everywhere, or deny one it does. A deny on
 * any of a member's roles wins over an allow on another.
 *
 * Admins and the owner have everything in every channel, so they are not
 * offered. On a private channel only roles that can see it have anything to
 * override, and adding one is done through who can see it.
 *
 * A category's overrides work the same way, and are copied to every channel
 * that follows the category.
 */
export function ChannelOverridesEditor({ target }: { target: OverrideTarget }) {
  const { hasServerPermission } = usePermissions();
  const authority = useRoleAuthority();
  const holder = target.kind === "channel" ? target.channel : target.category;
  const serverId = holder.serverId;
  const roles = useServerRoles(serverId);
  const targetId = holder.id;
  const where = target.kind === "channel" ? `#${target.channel.name}` : target.category.name;

  const [overrides, setOverrides] = useState<IChannelRoleOverride[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Masks>(EMPTY);
  const [isSaving, setIsSaving] = useState(false);

  const canEditRoles = hasServerPermission("update_roles");
  // a category can hold either kind of channel, so it offers both kinds' permissions
  const kind = target.kind === "category" ? "any" : target.channel.type === ChannelType.SERVER_VOICE ? "voice" : "text";
  const permissions = useMemo(
    () =>
      kind === "any"
        ? Array.from(new Set([...channelPermissionsFor("text"), ...channelPermissionsFor("voice")]))
        : channelPermissionsFor(kind),
    [kind],
  );

  const load = useCallback(async () => {
    try {
      const res =
        target.kind === "channel"
          ? await api.role.getChannelRoleOverrides(serverId, targetId)
          : await api.role.getCategoryRoleOverrides(serverId, targetId);
      setOverrides(res.overrides);
      setLoadFailed(false);
    } catch (error) {
      console.debug("failed to load overrides:", error);
      setLoadFailed(true);
    }
  }, [serverId, targetId, target.kind]);

  // the access list lives in the same rows, so a change to it changes these
  const accessKey = (holder.accessRoleIds ?? []).join(",");
  useEffect(() => {
    void load();
  }, [load, accessKey, holder.isPrivate]);

  const overrideFor = useCallback(
    (roleId: number) => overrides?.find((override) => override.roleId === roleId),
    [overrides],
  );

  const offeredRoles = useMemo(
    () => [...roles].filter((role) => !isAdminRole(role)).sort((a, b) => a.position - b.position),
    [roles],
  );

  // the roles listed on the left: any with an entry here
  const listedRoles = offeredRoles.filter((role) => !!overrideFor(role.id));
  const addableRoles = holder.isPrivate ? [] : offeredRoles.filter((role) => !overrideFor(role.id));

  const selectedRole = selectedRoleId !== null ? offeredRoles.find((role) => role.id === selectedRoleId) : undefined;
  const saved = selectedRole ? toMasks(overrideFor(selectedRole.id)) : EMPTY;
  const isDirty = draft.allow !== saved.allow || draft.deny !== saved.deny;

  // start on the first role listed, and follow the saved value when it changes
  useEffect(() => {
    if (selectedRoleId === null && listedRoles.length > 0) setSelectedRoleId(listedRoles[0].id);
  }, [selectedRoleId, listedRoles]);

  useEffect(() => {
    setDraft(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRoleId, saved.allow, saved.deny]);

  const canEditRole = (role: IServerRole) => canEditRoles && authority.canManageRole(role);

  /** why this cell cannot be set to `state`, or null when it can */
  const lockReason = (role: IServerRole, permission: ChannelPermission, state: OverrideState): string | null => {
    if (!canEditRoles) return "You need the Edit roles permission to change overrides";
    if (!authority.canManageRole(role)) return "You can only change roles below your own";
    const bit = channelPermissions[permission];
    // allowing hands the permission out, so it has to be one you hold; one
    // already allowed can be taken back regardless
    if (state === "allow" && (authority.grantableChannelMask & bit) !== bit && (saved.allow & bit) !== bit) {
      return "You can only allow permissions you have yourself";
    }
    return null;
  };

  const save = async (masks: Masks) => {
    if (!selectedRole) return;
    setIsSaving(true);
    try {
      const allow = channelFlags(masks.allow);
      const deny = channelFlags(masks.deny);
      if (target.kind === "channel") {
        await channelActions.setChannelRoleOverride(serverId, targetId, selectedRole.id, allow, deny);
      } else {
        await api.role.setCategoryRoleOverride(serverId, targetId, selectedRole.id, allow, deny);
      }
      await load();
      toast.success(`Saved ${selectedRole.name}'s permissions in ${where}`);
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't save the override."));
    } finally {
      setIsSaving(false);
    }
  };

  const addRole = (roleId: number) => {
    setOverrides((current) => [...(current ?? []), { roleId, allowPermissionMask: "0", denyPermissionMask: "0" }]);
    setSelectedRoleId(roleId);
  };

  if (loadFailed) {
    return (
      <p className="text-sm text-foreground/60">
        Couldn't load the overrides.{" "}
        <button className="underline" onClick={() => void load()}>
          Try again
        </button>
      </p>
    );
  }

  if (overrides === null) {
    return <p className="text-sm text-foreground/50">Loading overrides…</p>;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-4 md:flex-row">
        {/* roles with overrides */}
        <div className="md:w-52 shrink-0 space-y-2">
          <div className="space-y-1">
            {listedRoles.length === 0 ? (
              <p className="text-xs text-foreground/45 px-1 py-2">
                {holder.isPrivate
                  ? "No roles can see it yet. Choose some above."
                  : "No overrides. Every role uses its defaults here."}
              </p>
            ) : null}
            {listedRoles.map((role) => {
              const masks = toMasks(overrideFor(role.id));
              const changes = permissions.filter((permission) => stateOf(masks, permission) !== "inherit").length;
              return (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => setSelectedRoleId(role.id)}
                  className={cn(
                    "w-full flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors",
                    selectedRoleId === role.id
                      ? "bg-foreground/15 text-foreground"
                      : "text-foreground/70 hover:bg-foreground/10",
                  )}>
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: role.color || "#99aab5" }}
                  />
                  <span className="min-w-0 flex-1 truncate">{role.name}</span>
                  {!canEditRole(role) ? <Lock size={11} className="text-foreground/35 shrink-0" /> : null}
                  {changes > 0 ? <span className="text-[10px] text-foreground/45 shrink-0">{changes}</span> : null}
                </button>
              );
            })}
          </div>

          {addableRoles.length > 0 && canEditRoles ? (
            <Select value="" onValueChange={(value) => addRole(Number(value))}>
              <SelectTrigger className="h-8 text-xs" aria-label="Add a role override">
                <span className="flex items-center gap-1.5 text-foreground/70">
                  <Plus size={13} />
                  <SelectValue placeholder="Add a role" />
                </span>
              </SelectTrigger>
              <SelectContent>
                {addableRoles.map((role) => (
                  <SelectItem key={role.id} value={String(role.id)} disabled={!authority.canManageRole(role)}>
                    {role.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>

        {/* the chosen role's permissions here */}
        <div className="flex-1 min-w-0">
          {!selectedRole ? (
            <p className="text-sm text-foreground/50 py-2">Choose a role to see what it can do here.</p>
          ) : (
            <div className="space-y-3">
              <div className="rounded-lg border border-foreground/10 divide-y divide-foreground/5">
                {permissions.map((permission) => {
                  const { label, description } = channelPermissionLabel(permission);
                  const state = stateOf(draft, permission);
                  const bit = channelPermissions[permission];
                  const byDefault = (parsePermissionMask(selectedRole.defaultChannelPermissionMask) & bit) === bit;
                  return (
                    <div key={permission} className="flex items-center gap-3 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm text-foreground">{label}</div>
                        <div className="text-xs text-foreground/45 truncate" title={description}>
                          {state === "inherit"
                            ? `Default for this role: ${byDefault ? "allowed" : "not allowed"}`
                            : description}
                        </div>
                      </div>
                      <div
                        role="radiogroup"
                        aria-label={label}
                        className="flex shrink-0 overflow-hidden rounded-md border border-foreground/10">
                        {(
                          [
                            { value: "deny", icon: X, title: "Deny", on: "bg-red-500/80 text-white" },
                            { value: "inherit", icon: Minus, title: "Use the role's default", on: "bg-foreground/20" },
                            { value: "allow", icon: Check, title: "Allow", on: "bg-emerald-500/80 text-white" },
                          ] as const
                        ).map((option) => {
                          const reason = lockReason(selectedRole, permission, option.value);
                          const checked = state === option.value;
                          return (
                            <button
                              key={option.value}
                              type="button"
                              role="radio"
                              aria-checked={checked}
                              aria-label={`${option.title}: ${label}`}
                              title={reason ?? option.title}
                              disabled={reason !== null && !checked}
                              onClick={() => setDraft((current) => withState(current, permission, option.value))}
                              className={cn(
                                "flex h-7 w-8 items-center justify-center transition-colors disabled:cursor-not-allowed disabled:opacity-35",
                                checked ? option.on : "text-foreground/50 hover:bg-foreground/10",
                              )}>
                              <option.icon size={14} />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {canEditRole(selectedRole) ? (
                <div className="flex items-center justify-end gap-2">
                  {(saved.allow !== 0n || saved.deny !== 0n) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isSaving}
                      onClick={() => void save(EMPTY)}
                      className="mr-auto text-xs text-foreground/60 hover:text-red-400">
                      <Trash2 size={13} />
                      {holder.isPrivate ? "Clear overrides" : "Remove override"}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={!isDirty || isSaving} onClick={() => setDraft(saved)}>
                    Reset
                  </Button>
                  <Button
                    size="sm"
                    disabled={!isDirty || isSaving}
                    onClick={() => void save(draft)}
                    className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
                    {isSaving ? "Saving..." : "Save"}
                  </Button>
                </div>
              ) : (
                <p className="flex items-center gap-1.5 text-xs text-foreground/45">
                  <Lock size={12} />
                  {canEditRoles
                    ? "This role is above your own, so you can't change it."
                    : "You need the Edit roles permission to change overrides."}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
