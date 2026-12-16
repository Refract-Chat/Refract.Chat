import { Fragment, ReactNode } from "react";
import { AlertTriangle, Lock } from "lucide-react";

import {
  IPermissionRef,
  PERMISSION_ACTIONS,
  PERMISSION_ACTION_GROUPS,
  PERMISSION_CELLS,
  PERMISSION_RESOURCES,
  PERMISSION_VERBS,
  PermissionVerb,
  channelPermissions,
  expandServerPermissions,
  serverPermissions,
} from "@refract-chat/sdk";

import { Checkbox } from "../ui/checkbox";
import { cn } from "../ui/utils";
import { InfoHint } from "../ui/info-hint";

export interface PermissionMasks {
  server: bigint;
  channel: bigint;
}

interface PermissionMatrixProps {
  value: PermissionMasks;
  onChange: (value: PermissionMasks) => void;
  /** what the role had when it was loaded: bits already set may be cleared even if the editor lacks them */
  saved: PermissionMasks;
  /** what the editor may hand out */
  grantable: PermissionMasks;
  disabled?: boolean;
}

const VERB_LABELS: Record<PermissionVerb, string> = {
  create: "Create",
  read: "Read",
  update: "Update",
  delete: "Delete",
};

const bitFor = (ref: IPermissionRef) =>
  ref.scope === "server" ? serverPermissions[ref.key] : channelPermissions[ref.key];

const isSet = (masks: PermissionMasks, ref: IPermissionRef) => {
  const bit = bitFor(ref);
  // server bits count what server_admin and the older coarse bits imply
  const mask = ref.scope === "server" ? expandServerPermissions(masks.server) : masks.channel;
  return (mask & bit) === bit;
};

const isStoredSet = (masks: PermissionMasks, ref: IPermissionRef) => {
  const bit = bitFor(ref);
  return ((ref.scope === "server" ? masks.server : masks.channel) & bit) === bit;
};

/**
 * Everything a role allows, laid out as create/read/update/delete for each
 * resource, then the actions a member may perform.
 *
 * Deny first: nothing is ticked unless the role grants it. Administrator
 * implies every other box, so while it is ticked they show as granted and
 * cannot be changed individually.
 */
export function PermissionMatrix({ value, onChange, saved, grantable, disabled = false }: PermissionMatrixProps) {
  const isAdministrator = (value.server & serverPermissions.server_admin) === serverPermissions.server_admin;

  const toggle = (ref: IPermissionRef, checked: boolean) => {
    const bit = bitFor(ref);
    if (ref.scope === "server") {
      onChange({ ...value, server: checked ? value.server | bit : value.server & ~bit });
    } else {
      onChange({ ...value, channel: checked ? value.channel | bit : value.channel & ~bit });
    }
  };

  /** why a box cannot be changed, or null when it can */
  const lockReason = (ref: IPermissionRef): string | null => {
    if (disabled) return "You cannot change this role";
    if (isAdministrator && !(ref.scope === "server" && ref.key === "server_admin")) {
      return "Administrators have every permission";
    }
    const held = isSet(grantable, ref);
    // a box already ticked can be cleared by anyone who can edit the role
    if (!held && !(isStoredSet(value, ref) && isStoredSet(saved, ref))) {
      return "You can only grant permissions you have yourself";
    }
    return null;
  };

  const renderToggle = (ref: IPermissionRef, label: string, description: string) => {
    const reason = lockReason(ref);
    const checked = isAdministrator || isStoredSet(value, ref);
    return (
      <span className="inline-flex items-center gap-1" title={reason ?? description}>
        <Checkbox
          checked={checked}
          disabled={reason !== null}
          onCheckedChange={(next) => toggle(ref, next === true)}
          aria-label={label}
        />
        {reason && !isAdministrator && !disabled ? <Lock size={10} className="text-foreground/35" aria-hidden /> : null}
      </span>
    );
  };

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div>
          <div className="flex items-center">
            <h3 className="text-xs font-bold text-foreground/70 uppercase tracking-wide">What this role can manage</h3>
            <InfoHint>
              Nothing is allowed unless it is ticked. Channel permissions apply in every channel unless a channel is
              private or overrides them.
            </InfoHint>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-foreground/10">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-foreground/5 text-foreground/60 text-xs uppercase tracking-wide">
                <th scope="col" className="text-left font-semibold px-3 py-2">
                  Resource
                </th>
                {PERMISSION_VERBS.map((verb) => (
                  <th key={verb} scope="col" className="font-semibold px-2 py-2 w-20 text-center">
                    {VERB_LABELS[verb]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PERMISSION_RESOURCES.map((resource) => {
                const cells = PERMISSION_CELLS.filter((cell) => cell.resource === resource.id);
                const rendered: ReactNode[] = [];
                for (let index = 0; index < PERMISSION_VERBS.length; index++) {
                  const verb = PERMISSION_VERBS[index];
                  const cell = cells.find((candidate) => candidate.verbs[0] === verb);
                  if (cell) {
                    rendered.push(
                      <td key={verb} colSpan={cell.verbs.length} className="px-2 py-2 text-center">
                        <span className="inline-flex flex-col items-center gap-0.5">
                          {renderToggle(cell.permission, cell.label, cell.description)}
                          {cell.verbs.length > 1 ? (
                            <span className="text-[10px] text-foreground/40">{cell.label}</span>
                          ) : null}
                        </span>
                      </td>,
                    );
                    index += cell.verbs.length - 1;
                    continue;
                  }
                  if (verb === "read" && resource.readNote) {
                    rendered.push(
                      <td key={verb} className="px-2 py-2 text-center text-[11px] text-foreground/40">
                        {resource.readNote}
                      </td>,
                    );
                    continue;
                  }
                  rendered.push(
                    <td key={verb} className="px-2 py-2 text-center text-foreground/20" aria-label="Not applicable">
                      —
                    </td>,
                  );
                }

                return (
                  <tr key={resource.id} className="border-t border-foreground/5">
                    <th scope="row" className="text-left font-normal px-3 py-2">
                      <span className="block text-foreground font-medium">{resource.label}</span>
                      <span className="block text-xs text-foreground/45">{resource.description}</span>
                    </th>
                    {rendered}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <div className="flex items-center">
            <h3 className="text-xs font-bold text-foreground/70 uppercase tracking-wide">What this role can do</h3>
            <InfoHint>Actions members with this role may perform.</InfoHint>
          </div>
        </div>

        {PERMISSION_ACTION_GROUPS.map((group) => (
          <div key={group} className="space-y-2">
            <h4 className="text-[11px] font-semibold text-foreground/50 uppercase tracking-wider">{group}</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PERMISSION_ACTIONS.filter((action) => action.group === group).map((action) => {
                const id = `perm-${action.permission.scope}-${action.permission.key}`;
                const reason = lockReason(action.permission);
                const checked = action.dangerous
                  ? isStoredSet(value, action.permission)
                  : isAdministrator || isStoredSet(value, action.permission);
                return (
                  <Fragment key={id}>
                    <label
                      htmlFor={id}
                      title={reason ?? undefined}
                      className={cn(
                        "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors",
                        action.dangerous ? "border-red-500/30 bg-red-500/5" : "border-foreground/10 bg-foreground/5",
                        reason ? "cursor-not-allowed" : "cursor-pointer hover:bg-foreground/10",
                      )}>
                      <Checkbox
                        id={id}
                        className="mt-0.5"
                        checked={checked}
                        disabled={reason !== null}
                        onCheckedChange={(next) => toggle(action.permission, next === true)}
                      />
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                          {action.dangerous ? <AlertTriangle size={13} className="text-red-400" aria-hidden /> : null}
                          {action.label}
                          {reason && !isAdministrator && !disabled ? (
                            <Lock size={10} className="text-foreground/35" aria-hidden />
                          ) : null}
                          <InfoHint className="ml-0" label={`About ${action.label}`}>
                            {action.description}
                          </InfoHint>
                        </span>
                      </span>
                    </label>
                  </Fragment>
                );
              })}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
