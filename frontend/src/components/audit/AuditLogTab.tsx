import { useCallback, useEffect, useState } from "react";
import { ScrollText } from "lucide-react";

import {
  ChannelType,
  api,
  AUDIT_LOG_ACTIONS,
  AuditLogAction,
  IAuditLogEntry,
  isApiErrorResponse,
  PERMISSION_ACTIONS,
  PERMISSION_CELLS,
} from "@refract-chat/sdk";

import { UserAvatar } from "../UserAvatar";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { useServerCategories } from "../../hooks/useChannels";
import { useCurrentServer } from "../../hooks/useSelection";

const PAGE_SIZE = 50;
const EVERYTHING = "all";

type Target = string;

const soundboardThing = (entry: IAuditLogEntry) =>
  entry.details?.kind === "soundboard_category" ? "sound category" : "sound";

/** a filter label, and the sentence an entry reads as after the actor's name */
const ACTIONS: Record<AuditLogAction, { label: string; says: (target: Target, entry: IAuditLogEntry) => string }> = {
  server_update: { label: "Server updated", says: () => "updated the server" },
  ownership_transfer: { label: "Ownership transferred", says: (t) => `transferred ownership to ${t}` },
  channel_create: {
    label: "Channel created",
    says: (t, entry) => {
      const source = entry.details?.duplicatedFrom as { name?: string } | undefined;
      return source?.name ? `duplicated #${source.name} as #${t}` : `created the channel #${t}`;
    },
  },
  channel_update: { label: "Channel updated", says: (t) => `updated the channel #${t}` },
  channel_delete: { label: "Channel deleted", says: (t) => `deleted the channel #${t}` },
  channel_overrides_update: { label: "Channel permissions", says: (t) => `changed role permissions in #${t}` },
  category_create: { label: "Category created", says: (t) => `created the category ${t}` },
  category_update: { label: "Category updated", says: (t) => `updated the category ${t}` },
  category_delete: { label: "Category deleted", says: (t) => `deleted the category ${t}` },
  category_overrides_update: { label: "Category permissions", says: (t) => `changed role permissions in ${t}` },
  role_create: { label: "Role created", says: (t) => `created the role ${t}` },
  role_update: { label: "Role updated", says: (t) => `updated the role ${t}` },
  role_delete: { label: "Role deleted", says: (t) => `deleted the role ${t}` },
  member_roles_update: {
    label: "Member roles",
    says: (t, entry) => (entry.targetType === "role" ? `changed who has ${t}` : `changed ${t}'s roles`),
  },
  member_nickname_update: {
    label: "Nickname changed",
    says: (t, entry) =>
      entry.actor && entry.actor.id === entry.targetId ? "changed their nickname" : `changed ${t}'s nickname`,
  },
  member_kick: { label: "Member kicked", says: (t) => `kicked ${t}` },
  member_ban: { label: "Member banned", says: (t) => `banned ${t}` },
  member_unban: { label: "Ban lifted", says: (t) => `lifted ${t}'s ban` },
  ban_note_update: { label: "Ban note edited", says: (t) => `edited the note on ${t}'s ban` },
  member_timeout: { label: "Member timed out", says: (t) => `timed out ${t}` },
  member_timeout_remove: { label: "Timeout removed", says: (t) => `ended ${t}'s timeout` },
  member_join_link: {
    label: "Joined with a link",
    says: (_t, entry) => `joined with the invite link ${String(entry.details?.code ?? "")}`.trim(),
  },
  invite_link_create: { label: "Invite link created", says: (t) => `created the invite link ${t}` },
  invite_link_revoke: { label: "Invite link revoked", says: (t) => `revoked the invite link ${t}` },
  badge_create: { label: "Badge created", says: (t) => `created the badge ${t}` },
  badge_update: { label: "Badge updated", says: (t) => `updated the badge ${t}` },
  badge_delete: { label: "Badge deleted", says: (t) => `deleted the badge ${t}` },
  badge_assign: {
    label: "Badge given",
    says: (t, entry) => `gave ${t} the ${String(entry.details?.badge ?? "")} badge`.replace("the  badge", "a badge"),
  },
  badge_unassign: {
    label: "Badge taken away",
    says: (t, entry) =>
      `took the ${String(entry.details?.badge ?? "")} badge from ${t}`.replace("the  badge", "a badge"),
  },
  soundboard_create: { label: "Sound added", says: (t, entry) => `added the ${soundboardThing(entry)} ${t}` },
  soundboard_update: {
    label: "Sound updated",
    says: (t, entry) =>
      entry.details?.kind === "soundboard_category" && !entry.targetName
        ? "reordered the sound categories"
        : `updated the ${soundboardThing(entry)} ${t}`,
  },
  soundboard_delete: { label: "Sound removed", says: (t, entry) => `removed the ${soundboardThing(entry)} ${t}` },
  bot_create: { label: "Bot created", says: (t) => `created the bot ${t}` },
  bot_update: { label: "Bot updated", says: (t) => `updated the bot ${t}` },
  bot_rotate: { label: "Bot token regenerated", says: (t) => `regenerated the token for ${t}` },
  bot_delete: { label: "Bot removed", says: (t) => `removed the bot ${t}` },
};

/** how the role editor names a permission, or its key when the catalog does not list it */
function permissionLabel(key: string): string {
  const entry =
    PERMISSION_ACTIONS.find((action) => action.permission.key === key) ??
    PERMISSION_CELLS.find((cell) => cell.permission.key === key);
  return entry?.label ?? key.replace(/_/g, " ");
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  return `${Math.round(hours / 24)} days`;
}

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const quoted = (value: unknown) => (value === null || value === undefined || value === "" ? "none" : `"${value}"`);
const list = (value: unknown) => (Array.isArray(value) ? value.map(String).join(", ") : String(value));
const permissions = (value: unknown) =>
  Array.isArray(value) ? value.map((k) => permissionLabel(String(k))).join(", ") : "";
const isChange = (value: unknown): value is { from: unknown; to: unknown } =>
  !!value && typeof value === "object" && "from" in value && "to" in value;

/** each thing an entry's details say, as a short line */
function describeDetails(entry: IAuditLogEntry, categoryName: (id: unknown) => string): string[] {
  const details = entry.details;
  if (!details) return [];
  const lines: string[] = [];

  for (const [key, value] of Object.entries(details)) {
    switch (key) {
      case "name":
        if (isChange(value)) lines.push(`Name: ${quoted(value.from)} → ${quoted(value.to)}`);
        break;
      case "from":
        if (entry.action === "member_nickname_update") lines.push(`Nickname: ${quoted(value)} → ${quoted(details.to)}`);
        break;
      case "topic":
        lines.push("Changed the topic");
        break;
      case "description":
        lines.push("Changed the description");
        break;
      case "icon":
        lines.push("Changed the icon");
        break;
      case "banner":
        lines.push("Changed the banner");
        break;
      case "color":
        lines.push(isChange(value) ? `Colour: ${value.from ?? "none"} → ${value.to ?? "none"}` : `Colour: ${value}`);
        break;
      case "categoryId":
        if (isChange(value)) lines.push(`Moved from ${categoryName(value.from)} to ${categoryName(value.to)}`);
        break;
      case "isPrivate": {
        const now = isChange(value) ? value.to : value;
        lines.push(now ? "Made private" : "Made public");
        break;
      }
      case "slowModeSeconds":
        if (isChange(value)) {
          const show = (s: unknown) => (Number(s) > 0 ? formatDuration(Number(s)) : "off");
          lines.push(`Slow mode: ${show(value.from)} → ${show(value.to)}`);
        }
        break;
      case "userLimit":
        if (isChange(value)) {
          const show = (n: unknown) => (Number(n) > 0 ? String(n) : "no limit");
          lines.push(`User limit: ${show(value.from)} → ${show(value.to)}`);
        }
        break;
      case "accessRoleIds":
        lines.push("Changed which roles can see it");
        break;
      case "syncedWithCategory":
        lines.push("Synced with its category");
        break;
      case "syncedChannels":
        if (Number(value) > 0) lines.push(`Applied to ${value} ${value === 1 ? "channel" : "channels"} following it`);
        break;
      case "permissionsAdded":
        lines.push(`Allowed: ${permissions(value)}`);
        break;
      case "permissionsRemoved":
        lines.push(`Took away: ${permissions(value)}`);
        break;
      case "role": {
        const role = value as { name?: string };
        const allow = permissions(details.allow);
        const deny = permissions(details.deny);
        lines.push(
          `For ${role?.name ?? "a deleted role"}: ${
            [allow && `allowed ${allow}`, deny && `denied ${deny}`].filter(Boolean).join("; ") ||
            "back to the role's own permissions"
          }`,
        );
        break;
      }
      case "added":
        lines.push(`Roles given: ${list(value)}`);
        break;
      case "removed":
        lines.push(`Roles taken away: ${list(value)}`);
        break;
      case "membersAdded":
        lines.push(`Given to: ${list(value)}`);
        break;
      case "membersRemoved":
        lines.push(`Taken from: ${list(value)}`);
        break;
      case "heldBy":
        if (Number(value) > 0) lines.push(`${value} ${value === 1 ? "member had" : "members had"} it`);
        break;
      case "reason":
        lines.push(`Told them: ${value}`);
        break;
      case "permanent":
        lines.push("Permanent");
        break;
      case "durationSeconds":
        lines.push(`For ${formatDuration(Number(value))}`);
        break;
      case "hiddenMessages":
        lines.push(`Hid ${value} ${value === 1 ? "message" : "messages"}`);
        break;
      case "unhiddenMessages":
        lines.push(`Showed ${value} hidden ${value === 1 ? "message" : "messages"} again`);
        break;
      case "wasMember":
        if (value === false) lines.push("Was not in the server");
        break;
      case "cleared":
        if (value) lines.push("Cleared the note");
        break;
      case "maxUses":
        lines.push(value ? `Works ${value} ${value === 1 ? "time" : "times"}` : "No use limit");
        break;
      case "expiresAt":
        if (entry.action === "invite_link_create") {
          lines.push(value ? `Expires ${formatTime(String(value))}` : "Never expires");
        }
        break;
      case "uses":
        lines.push(`Used ${value} ${value === 1 ? "time" : "times"}`);
        break;
      case "type":
        if (entry.action === "channel_create")
          lines.push(value === ChannelType.SERVER_VOICE ? "Voice channel" : "Text channel");
        break;
      default:
        break;
    }
  }
  return lines;
}

/**
 * Who did what in the server, newest first: bans, role and channel changes,
 * invite links and the rest. Names are kept as they were, so an entry about
 * a deleted channel still says which.
 */
export function AuditLogTab() {
  const currentServer = useCurrentServer();
  const serverCategories = useServerCategories(currentServer?.id);
  const serverId = currentServer?.id;

  const [action, setAction] = useState<string>(EVERYTHING);
  const [entries, setEntries] = useState<IAuditLogEntry[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(
    async (before?: number) => {
      if (!serverId) return;
      try {
        const res = await api.server.getAuditLog(serverId, {
          before,
          limit: PAGE_SIZE,
          action: action === EVERYTHING ? undefined : (action as AuditLogAction),
        });
        setEntries((current) => (before && current ? [...current, ...res.entries] : res.entries));
        setHasMore(res.hasMore);
        setLoadError(null);
      } catch (error) {
        setLoadError(isApiErrorResponse(error) && error.message ? error.message : "Couldn't load the audit log.");
      }
    },
    [serverId, action],
  );

  useEffect(() => {
    setEntries(null);
    void load();
  }, [load]);

  const loadMore = async () => {
    const last = entries?.[entries.length - 1];
    if (!last) return;
    setIsLoadingMore(true);
    await load(last.id);
    setIsLoadingMore(false);
  };

  const categoryName = (id: unknown) =>
    id === null || id === undefined
      ? "no category"
      : (serverCategories.find((category) => category.id === id)?.name ?? "a deleted category");

  if (!currentServer) return null;

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex items-start justify-between gap-4">
        <p className="text-foreground/60 text-sm">Who did what in {currentServer.name}, newest first.</p>
        <Select value={action} onValueChange={setAction}>
          <SelectTrigger aria-label="Show" className="w-48 shrink-0">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={EVERYTHING}>Everything</SelectItem>
            {AUDIT_LOG_ACTIONS.map((key) => (
              <SelectItem key={key} value={key}>
                {ACTIONS[key].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {loadError ? (
        <p className="text-sm text-red-400">
          {loadError}{" "}
          <button className="underline" onClick={() => void load()}>
            Try again
          </button>
        </p>
      ) : entries === null ? (
        <p className="text-sm text-foreground/50">Loading the audit log…</p>
      ) : entries.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-foreground/15 py-10 text-foreground/45">
          <ScrollText size={22} />
          <p className="text-sm">
            {action === EVERYTHING ? "Nothing has been recorded yet." : "Nothing like that yet."}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {entries.map((entry) => {
            const actor = entry.actor?.username ?? "Someone";
            const target = entry.targetName ?? "something since deleted";
            const lines = describeDetails(entry, categoryName);
            return (
              <div
                key={entry.id}
                data-testid="audit-entry"
                className="flex items-start gap-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
                <UserAvatar
                  user={entry.actor}
                  name={actor}
                  size="md"
                  avatarClassName="w-8 h-8 border border-foreground/10"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground/85 break-words">
                    <span className="font-semibold text-foreground">{actor}</span>{" "}
                    {ACTIONS[entry.action]?.says(target, entry) ?? entry.action}
                  </p>
                  {lines.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 text-xs text-foreground/55">
                      {lines.map((line, index) => (
                        <li key={index} className="break-words">
                          {line}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <p className="mt-1 text-[11px] text-foreground/40">{formatTime(entry.createdAt)}</p>
                </div>
              </div>
            );
          })}
          {hasMore ? (
            <div className="flex justify-center pt-1">
              <Button size="sm" variant="outline" disabled={isLoadingMore} onClick={() => void loadMore()}>
                {isLoadingMore ? "Loading..." : "Load more"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
