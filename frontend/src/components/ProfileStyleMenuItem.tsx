import { usePreferences } from "../contexts/PreferencesContext";
import { ContextMenuCheckboxItem } from "./ui/context-menu";

type ProfileStyleMenuItemProps =
  | { scope: "server"; serverId: number }
  | { scope: "user"; userId: number; serverId?: number };

/** A viewer preference: disabling CSS here never changes the author's profile. */
export function ProfileStyleMenuItem(props: ProfileStyleMenuItemProps) {
  const { preferences, updatePreferences } = usePreferences();
  const key = props.scope === "server" ? "disabledProfileStylesForServers" : "disabledProfileStylesForUsers";
  const id = props.scope === "server" ? props.serverId : props.userId;
  const disabledIds = preferences[key] ?? [];
  const globallyDisabled = preferences.showProfileStyles === false;
  const serverDisabled =
    props.scope === "user" &&
    props.serverId !== undefined &&
    (preferences.disabledProfileStylesForServers ?? []).includes(props.serverId);
  const scopeDescription = props.scope === "server" ? "Only for you in this server." : "Only for you, everywhere.";
  const broaderSetting = globallyDisabled
    ? "CSS is also disabled globally."
    : serverDisabled
      ? "CSS is also disabled in this server."
      : null;

  return (
    <ContextMenuCheckboxItem
      aria-label="Disable custom CSS"
      checked={disabledIds.includes(id)}
      onCheckedChange={(checked) =>
        updatePreferences({
          [key]: checked ? [...new Set([...disabledIds, id])] : disabledIds.filter((disabledId) => disabledId !== id),
        })
      }
      className="cursor-pointer"
      title={`${scopeDescription}${broaderSetting ? ` ${broaderSetting}` : ""}`}>
      <span className="min-w-0">
        <span className="block">Disable custom CSS</span>
        <span className="block text-xs text-foreground/50">{scopeDescription}</span>
        {broaderSetting && <span className="block text-xs text-foreground/50">{broaderSetting}</span>}
      </span>
    </ContextMenuCheckboxItem>
  );
}
