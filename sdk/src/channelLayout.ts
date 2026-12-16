/**
 * The order a server's channels are shown in, the same in every client: the
 * channels in no category first, then each category in its order, each with
 * its channels in theirs. A channel's position counts within its category,
 * and text and voice channels share one order.
 */

type ChannelLike = { id: number; categoryId?: number | null; position: number };
type CategoryLike = { id: number; position: number };

export interface ChannelLayoutSection<C, G> {
  /** null for the channels in no category, which come first */
  category: G | null;
  channels: C[];
}

const byPosition = (a: { id: number; position: number }, b: { id: number; position: number }) =>
  a.position - b.position || a.id - b.id;

/**
 * The channels in no category, then every category with its channels, each
 * in order. An empty category keeps its place. A channel whose category is
 * not among `categories` (one created before the layout caught up) is shown
 * with the uncategorised ones rather than lost.
 */
export function arrangeServerChannels<C extends ChannelLike, G extends CategoryLike>(
  channels: readonly C[],
  categories: readonly G[],
): ChannelLayoutSection<C, G>[] {
  const sections: ChannelLayoutSection<C, G>[] = [
    { category: null, channels: [] },
    ...[...categories].sort(byPosition).map((category) => ({ category, channels: [] as C[] })),
  ];
  const sectionByCategory = new Map(sections.slice(1).map((section) => [section.category!.id, section]));
  for (const channel of channels) {
    const section = (channel.categoryId != null && sectionByCategory.get(channel.categoryId)) || sections[0];
    section.channels.push(channel);
  }
  for (const section of sections) section.channels.sort(byPosition);
  return sections;
}

/** every channel in the order the sections show them */
export function flattenChannelLayout<C, G>(sections: readonly ChannelLayoutSection<C, G>[]): C[] {
  return sections.flatMap((section) => section.channels);
}
