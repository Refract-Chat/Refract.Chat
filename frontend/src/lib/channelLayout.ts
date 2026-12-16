/**
 * Moving channels about a server's layout: the sidebar and Server Settings ->
 * Channels drag them the same way, so both work out the new order here. Kept
 * free of React so it can be tested on its own.
 */
import {
  ChannelType,
  arrangeServerChannels,
  flattenChannelLayout,
  type ChannelLayoutSection,
  type IChannelType,
} from "@refract-chat/sdk";

type Placeable = { id: number; categoryId?: number | null; position: number };

/** the channel a server opens on: the first text channel the sidebar shows, or failing that its first channel */
export function firstShownChannel<C extends Placeable & { type: IChannelType }>(
  channels: readonly C[],
  categories: readonly { id: number; position: number }[],
): C | undefined {
  const shown = flattenChannelLayout(arrangeServerChannels(channels, categories));
  return shown.find((channel) => channel.type === ChannelType.SERVER_TEXT) ?? shown[0];
}

/** where a dragged channel lands: beside a channel, in its category, or last in a category (null: in none) */
export type ChannelDropTarget = { beside: number; after: boolean } | { into: number | null };

export function sameDropTarget(a: ChannelDropTarget | null, b: ChannelDropTarget | null): boolean {
  if (!a || !b) return a === b;
  if ("into" in a) return "into" in b && a.into === b.into;
  return "beside" in b && a.beside === b.beside && a.after === b.after;
}

/**
 * Every channel in its new order, the moved one carrying its new category,
 * once `movedId` is dropped on `target`; null when that changes nothing.
 */
export function moveChannel<C extends Placeable, G extends { id: number }>(
  sections: readonly ChannelLayoutSection<C, G>[],
  movedId: number,
  target: ChannelDropTarget,
): C[] | null {
  const moved = sections.flatMap((section) => section.channels).find((channel) => channel.id === movedId);
  if (!moved || ("beside" in target && target.beside === movedId)) return null;
  const lists = sections.map((section) => ({
    categoryId: section.category?.id ?? null,
    channels: section.channels.filter((channel) => channel.id !== movedId),
  }));
  const into =
    "into" in target
      ? lists.find((list) => list.categoryId === target.into)
      : lists.find((list) => list.channels.some((channel) => channel.id === target.beside));
  if (!into) return null;
  const index =
    "into" in target
      ? into.channels.length
      : into.channels.findIndex((channel) => channel.id === target.beside) + (target.after ? 1 : 0);
  into.channels.splice(index, 0, { ...moved, categoryId: into.categoryId });

  const next = lists.flatMap((list) => list.channels);
  const before = flattenChannelLayout(sections);
  const unchanged = next.every(
    (channel, at) => before[at].id === channel.id && (before[at].categoryId ?? null) === channel.categoryId,
  );
  return unchanged ? null : next;
}

/**
 * Where Alt and an arrow key take a channel: one row up or down among the
 * channels shown, crossing into the next category at either end of its own.
 * `sections` are the ones on screen, so it steps over channels hidden there.
 */
export function stepChannelTarget<C extends Placeable, G extends { id: number }>(
  sections: readonly ChannelLayoutSection<C, G>[],
  channelId: number,
  step: -1 | 1,
): ChannelDropTarget | null {
  const sectionIndex = sections.findIndex((section) => section.channels.some((channel) => channel.id === channelId));
  if (sectionIndex === -1) return null;
  const { channels } = sections[sectionIndex];
  const index = channels.findIndex((channel) => channel.id === channelId);
  const neighbour = channels[index + step];
  if (neighbour) return { beside: neighbour.id, after: step === 1 };

  const next = sections[sectionIndex + step];
  if (!next) return null;
  // up: last in the category above; down: first in the one below
  if (step === -1 || next.channels.length === 0) return { into: next.category?.id ?? null };
  return { beside: next.channels[0].id, after: false };
}

/**
 * Channels in their new order with positions counted within each category,
 * as the server numbers a new channel, so a move rewrites only its own
 * category and the one it left.
 */
export function placeWithinCategories<C extends Placeable>(channels: readonly C[]): C[] {
  const counts = new Map<number | null, number>();
  return channels.map((channel) => {
    const categoryId = channel.categoryId ?? null;
    const position = counts.get(categoryId) ?? 0;
    counts.set(categoryId, position + 1);
    return { ...channel, categoryId, position };
  });
}
