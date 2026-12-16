import {
  api,
  SocketEventType,
  type IChannel,
  type IChannelCategory,
  type ServerChannelsUpdatedEvent,
  type UserPermissionsChangedEvent,
} from "@refract-chat/sdk";

import { createKeyedStore } from "./dataStore.ts";
import { fetchScheduler, RESOURCES } from "./fetchScheduler.ts";
import { serverStore } from "./serverStore.ts";
import { userStore } from "./userStore.ts";

/**
 * Each server's channels and categories, by server id, as this user may see
 * them: each channel carries the permission mask the server worked out for
 * them. The open server's are read when it opens (DataBootstrap), a split
 * pane's when it shows another server (hooks/useServerScope), and the command
 * launcher's and servers page's for every server they list
 * (components/shell/useShellServers); all share one entry, and one request
 * in flight, per server.
 *
 * A layout change is sent to each member with the channels they may see, and
 * replaces the lists. That is also how permission changes arrive: the masks
 * come with the channels, and this store owns what else access changes (see
 * `accessChanged`), so a role edit costs no reads of the layout at all. Moving channels or categories here queues one writer
 * per server (`saveLayout`): until its last write is answered and the layout
 * read back, socket echoes of earlier writes do not undo a newer drag.
 */
export interface ServerChannels {
  channels: readonly IChannel[];
  categories: readonly IChannelCategory[];
  /** answered at least once; a refresh keeps the previous lists showing */
  loaded: boolean;
  /** the last read failed */
  failed: boolean;
}

export const NO_CHANNELS: readonly IChannel[] = [];
export const NO_CATEGORIES: readonly IChannelCategory[] = [];
const EMPTY: ServerChannels = { channels: NO_CHANNELS, categories: NO_CATEGORIES, loaded: false, failed: false };

const lists = createKeyedStore<number, ServerChannels>(
  (a, b) =>
    a.loaded === b.loaded && a.failed === b.failed && a.channels === b.channels && a.categories === b.categories,
);
const loading = new Map<number, Promise<ServerChannels>>();
/** per server, bumped by every whole new layout; a read sent before one is dropped */
const revisions = new Map<number, number>();
/** which server each held channel is in */
const serverOfChannel = new Map<number, number>();

interface LayoutSave {
  channels?: readonly IChannel[];
  categories?: readonly IChannelCategory[];
  version: number;
  done: Promise<void>;
}
/** one writer per server, keeping the latest complete placement until it saves */
const layoutSaves = new Map<number, LayoutSave>();
/** channels a server's list keeps though a read leaves them out: voice channels moved into (voiceAccessStore) */
let keptChannels: (serverId: number) => readonly IChannel[] = () => NO_CHANNELS;
// bumped on every change, for the readers that look channels up across servers
let revision = 0;
lists.subscribe(() => revision++);

const get = (serverId: number): ServerChannels => lists.get(serverId) ?? EMPTY;

function put(serverId: number, next: ServerChannels) {
  const previous = lists.get(serverId);
  previous?.channels.forEach((channel) => {
    if (serverOfChannel.get(channel.id) === serverId) serverOfChannel.delete(channel.id);
  });
  next.channels.forEach((channel) => serverOfChannel.set(channel.id, serverId));
  lists.set(serverId, next);
}

/** a whole layout, as a read or a socket event brought it */
function replace(serverId: number, read: readonly IChannel[], categories: readonly IChannelCategory[]) {
  revisions.set(serverId, (revisions.get(serverId) ?? 0) + 1);
  userStore.add(read.flatMap((channel) => (channel.members ?? []).map((member) => member.user)));
  const kept = keptChannels(serverId).filter((channel) => !read.some((item) => item.id === channel.id));
  const channels = kept.length > 0 ? [...read, ...kept] : read;
  put(serverId, {
    channels: channels.length > 0 ? channels : NO_CHANNELS,
    categories: categories.length > 0 ? categories : NO_CATEGORIES,
    loaded: true,
    failed: false,
  });
}

function changeChannels(serverId: number, update: (channels: readonly IChannel[]) => readonly IChannel[]) {
  const entry = lists.get(serverId);
  if (!entry) return;
  const next = update(entry.channels);
  if (next !== entry.channels) put(serverId, { ...entry, channels: next.length > 0 ? next : NO_CHANNELS });
}

/**
 * Read a server's layout, sharing a request already in flight, and resolve
 * to what is held afterwards. Throws when the request fails, leaving the
 * entry marked failed: empty if it was never read, else still showing what was.
 *
 * While a layout save is queued its placement wins over the answer; a save
 * that finished while this read was away already read back a newer layout.
 */
function load(serverId: number): Promise<ServerChannels> {
  const pending = loading.get(serverId);
  if (pending) return pending;

  const requestGeneration = lists.generation;
  const revision = revisions.get(serverId) ?? 0;
  const savingAtStart = layoutSaves.get(serverId);
  const request = api.server
    .getServerChannels(serverId)
    .then(
      (res) => {
        const isCurrent = requestGeneration === lists.generation && (revisions.get(serverId) ?? 0) === revision;
        const saving = layoutSaves.get(serverId);
        if (isCurrent && (!savingAtStart || saving)) {
          replace(
            serverId,
            saving?.channels ?? (res.channels as unknown as IChannel[]),
            saving?.categories ?? (res.categories as unknown as IChannelCategory[]),
          );
        }
        return get(serverId);
      },
      (error) => {
        if (requestGeneration === lists.generation && (revisions.get(serverId) ?? 0) === revision) {
          revisions.set(serverId, (revisions.get(serverId) ?? 0) + 1);
          const held = lists.get(serverId);
          put(serverId, held?.loaded ? { ...held, failed: true } : { ...EMPTY, failed: true });
        }
        throw error;
      },
    )
    .finally(() => {
      if (loading.get(serverId) === request) loading.delete(serverId);
    });
  loading.set(serverId, request);
  return request;
}

/** whether a reader should ask for this server's layout */
const needsLoad = (serverId: number) => !lists.get(serverId)?.loaded && !loading.has(serverId);

/** read a server's layout again; a failure leaves what was shown */
async function reload(serverId: number, stillCurrent: () => boolean = () => !layoutSaves.has(serverId)) {
  const requestGeneration = lists.generation;
  const revision = revisions.get(serverId) ?? 0;
  try {
    const res = await api.server.getServerChannels(serverId);
    // a newer whole layout, or the server dropped, while this was away
    if (requestGeneration !== lists.generation || (revisions.get(serverId) ?? 0) !== revision || !stillCurrent()) {
      return;
    }
    replace(serverId, res.channels as unknown as IChannel[], res.categories as unknown as IChannelCategory[]);
  } catch (error) {
    console.debug("failed to reload channels:", error);
  }
}

/**
 * Put a server's channels or categories where a drag left them, at once, and
 * write them, one request at a time. A drag while one is being written
 * replaces what the next write sends; after the last, the layout is read back
 * to take in other people's changes. `onFailure` is told of each write that
 * fails; a later write still sends the whole placement.
 */
function saveLayout(
  serverId: number,
  changes: { channels?: readonly IChannel[]; categories?: readonly IChannelCategory[] },
  onFailure: (error: unknown) => void,
): Promise<void> {
  const entry = get(serverId);
  put(serverId, {
    ...entry,
    ...(changes.channels && { channels: changes.channels }),
    ...(changes.categories && { categories: changes.categories }),
  });

  const active = layoutSaves.get(serverId);
  if (active) {
    Object.assign(active, changes);
    active.version++;
    return active.done;
  }
  const pending: LayoutSave = { ...changes, version: 0, done: Promise.resolve() };
  layoutSaves.set(serverId, pending);
  const requestGeneration = lists.generation;
  const isCurrent = () => requestGeneration === lists.generation && layoutSaves.get(serverId) === pending;
  pending.done = (async () => {
    while (isCurrent()) {
      const version = pending.version;
      try {
        await api.channel.updateLayout(serverId, {
          ...(pending.channels && {
            channels: pending.channels.map(({ id, categoryId, position }) => ({
              id,
              categoryId: categoryId ?? null,
              position,
            })),
          }),
          ...(pending.categories && {
            categories: pending.categories.map(({ id, position }) => ({ id, position })),
          }),
        });
      } catch (error) {
        if (!isCurrent()) return;
        onFailure(error);
      }
      // An earlier failure must not roll back a newer move. After the last
      // write, also reconcile peer changes whose socket events were deferred.
      if (isCurrent() && version === pending.version)
        await reload(serverId, () => isCurrent() && version === pending.version);
      if (version === pending.version) return;
    }
  })().finally(() => {
    if (layoutSaves.get(serverId) === pending) layoutSaves.delete(serverId);
  });
  return pending.done;
}

/**
 * This user's access to a server may have changed (the event is sent only to
 * the members it may concern). Their channels and masks came with the layout;
 * what is left is whether the server still shows for them, and what was
 * counted over the channels they could see: unread counts, the calendar badge
 * and invitations. Each is invalidated rather than read here, so a burst of
 * changes reads each once.
 */
function accessChanged(data: UserPermissionsChangedEvent) {
  const serverId = Number(data?.serverId);
  if (!serverId) return;
  if (data.visible === false) {
    serverStore.forget(serverId);
  } else if (!serverStore.get(serverId)) {
    // hidden until now: it comes back with the list, members and all
    fetchScheduler.invalidate(RESOURCES.servers);
  }
  fetchScheduler.invalidate(RESOURCES.unread);
  fetchScheduler.invalidate(RESOURCES.calendar, serverId);
  fetchScheduler.invalidate(RESOURCES.calendarInvitations);
}

function events() {
  return {
    // each member is sent the layout as they may see it, taken for servers
    // held or being read (a read in flight is then dropped). A previous
    // write's echo must not replace a newer queued drag: one read after the
    // last write supplies the layout then
    [SocketEventType.SERVER_CHANNELS_UPDATED]: (data: Partial<ServerChannelsUpdatedEvent>) => {
      const serverId = Number(data?.serverId);
      if (!serverId || !Array.isArray(data?.channels) || !Array.isArray(data?.categories)) return;
      if ((!lists.has(serverId) && !loading.has(serverId)) || layoutSaves.has(serverId)) return;
      replace(serverId, data.channels, data.categories);
    },
    // a channel was added to a server; the layout event usually follows
    [SocketEventType.CHANNEL_CREATED]: (data: { serverId?: number; channel?: IChannel }) => {
      const serverId = Number(data?.serverId);
      const channel = data?.channel;
      if (!serverId || !channel?.id) return;
      add(serverId, channel);
    },
    [SocketEventType.USER_PERMISSIONS_CHANGED]: accessChanged,
  };
}

/** a server this user is no longer in: its lists go, and any read still on its way with them */
function drop(serverId: number) {
  revisions.set(serverId, (revisions.get(serverId) ?? 0) + 1);
  loading.delete(serverId);
  layoutSaves.delete(serverId);
  lists.get(serverId)?.channels.forEach((channel) => {
    if (serverOfChannel.get(channel.id) === serverId) serverOfChannel.delete(channel.id);
  });
  lists.delete(serverId);
}

/** a channel this user can now see in a server whose layout is held, unless it is there already */
function add(serverId: number, channel: IChannel) {
  changeChannels(serverId, (channels) =>
    channels.some((item) => item.id === channel.id) ? channels : [...channels, channel],
  );
}

export const channelStore = {
  subscribe: lists.subscribe,
  /** a server's lists, the same object until they change; empty and not loaded until read */
  get,
  has: (serverId: number) => lists.has(serverId),
  /** a channel of any server held */
  channel(channelId: number): IChannel | undefined {
    const serverId = serverOfChannel.get(channelId);
    return serverId === undefined ? undefined : get(serverId).channels.find((channel) => channel.id === channelId);
  },
  /** changes whenever any server's lists do */
  revision: () => revision,
  /** every server whose lists are held or being read */
  servers: (): number[] => lists.keys(),
  /** the server a held channel is in */
  serverOf: (channelId: number): number | undefined => serverOfChannel.get(channelId),
  /** the server a held category is in */
  serverOfCategory: (categoryId: number): number | undefined =>
    lists.keys().find((serverId) => get(serverId).categories.some((category) => category.id === categoryId)),
  /** whether a layout save is queued for the server */
  isSaving: (serverId: number) => layoutSaves.has(serverId),
  /** from voiceAccessStore: channels to keep listed in a server whatever a read of its layout says */
  keepChannels(provider: (serverId: number) => readonly IChannel[]) {
    keptChannels = provider;
  },
  load,
  needsLoad,
  reload,
  saveLayout,
  replace,
  add,
  drop,
  /** one channel's details, as a save answered them */
  update: (serverId: number, channel: IChannel) =>
    changeChannels(serverId, (channels) =>
      channels.some((item) => item.id === channel.id)
        ? channels.map((item) => (item.id === channel.id ? { ...item, ...channel } : item))
        : channels,
    ),
  remove: (serverId: number, channelId: number) =>
    changeChannels(serverId, (channels) =>
      channels.some((item) => item.id === channelId) ? channels.filter((item) => item.id !== channelId) : channels,
    ),
  events,

  /** on sign-out or account switch: layouts are as one user may see them */
  clear() {
    lists.clear();
    loading.clear();
    revisions.clear();
    serverOfChannel.clear();
    layoutSaves.clear();
  },
};
