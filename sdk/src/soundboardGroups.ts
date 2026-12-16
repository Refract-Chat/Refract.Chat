import type { ISoundboardCategory, ISoundboardSound } from "./types/api.base.js";

export interface ISoundboardGroup {
  id: number | null;
  name: string;
  sounds: ISoundboardSound[];
}

export type SoundboardSort = "name" | "newest";

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

/**
 * A board's groups in the server's order: categories as listed, with
 * Uncategorized at `uncategorizedPosition` (last when omitted). Unknown or
 * deleted categories' sounds fall into Uncategorized. Groups left empty by the
 * query are dropped unless `keepEmpty` is set.
 */
export function groupSoundboardSounds(
  sounds: readonly ISoundboardSound[],
  categories: readonly ISoundboardCategory[] = [],
  {
    query = "",
    uncategorizedPosition,
    sort = "name",
    keepEmpty = false,
  }: { query?: string; uncategorizedPosition?: number; sort?: SoundboardSort; keepEmpty?: boolean } = {},
): ISoundboardGroup[] {
  const needle = query.trim().toLocaleLowerCase();
  const ordered: ISoundboardGroup[] = categories.map((category) => ({
    id: category.id,
    name: category.name,
    sounds: [],
  }));
  const uncategorized: ISoundboardGroup = { id: null, name: "Uncategorized", sounds: [] };
  ordered.splice(Math.min(uncategorizedPosition ?? ordered.length, ordered.length), 0, uncategorized);
  const groups = new Map(ordered.map((group) => [group.id, group]));

  const matchesGroup = (group: ISoundboardGroup) => !needle || group.name.toLocaleLowerCase().includes(needle);
  for (const sound of sounds) {
    const group = groups.get(sound.categoryId ?? null) ?? uncategorized;
    if (matchesGroup(group) || sound.name.toLocaleLowerCase().includes(needle)) group.sounds.push(sound);
  }
  return ordered
    .filter((group) => group.sounds.length > 0 || (keepEmpty && matchesGroup(group)))
    .map((group) => ({
      ...group,
      sounds: group.sounds.sort(
        sort === "newest" ? (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || byName(a, b) : byName,
      ),
    }));
}
