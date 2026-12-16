import { usePreferences } from "../contexts/PreferencesContext";

/**
 * The favourite servers in display order: the Home page's Favourites, which are also the servers
 * on the top bar. Kept under their legacy `pinnedServerIds` preference key.
 */
export function useServerFavourites() {
  const { preferences, updatePreferences } = usePreferences();
  const ids = preferences.pinnedServerIds ?? [];
  return {
    ids,
    isFavourite: (serverId: number) => ids.includes(serverId),
    toggle: (serverId: number) =>
      updatePreferences({
        pinnedServerIds: ids.includes(serverId) ? ids.filter((id) => id !== serverId) : [...ids, serverId],
      }),
    reorder: (next: number[]) => updatePreferences({ pinnedServerIds: next }),
  };
}
