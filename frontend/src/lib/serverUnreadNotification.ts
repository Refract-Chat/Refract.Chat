import type { IChannel, IServer, IUnreadServerSource } from "@refract-chat/sdk";

/** a server as listed, without its members (lib/stores/serverStore) */
type ServerSummary = Omit<IServer, "members">;

export interface ServerUnreadSourceVersion {
  at: number;
  messageId: number;
}

export function isNewerServerUnreadSource(source: ServerUnreadSourceVersion, before?: ServerUnreadSourceVersion) {
  return !before || source.at > before.at || (source.at === before.at && source.messageId > before.messageId);
}

/** One notification slot for every server, ordered by its newest unread channel. */
export function serverUnreadNotification({
  servers,
  sources,
  loadedChannels,
  unreadByChannel,
  mentionsByChannel,
  unreadByServer,
  mentionsByServer,
  isMuted,
}: {
  servers: readonly ServerSummary[];
  sources: readonly IUnreadServerSource[];
  loadedChannels: readonly IChannel[];
  unreadByChannel: Record<number, number>;
  mentionsByChannel: Record<number, number>;
  unreadByServer: Record<number, number>;
  mentionsByServer: Record<number, number>;
  isMuted: (channelId: number, serverId: number) => boolean;
}) {
  const serverById = new Map(servers.map((server) => [server.id, server]));
  const knownChannels = new Map(sources.map((source) => [source.channelId, source]));
  // Older instances have no source metadata. Loaded channels still give a useful destination.
  for (const channel of loadedChannels) {
    if (!channel.serverId || knownChannels.has(channel.id)) continue;
    knownChannels.set(channel.id, {
      channelId: channel.id,
      serverId: channel.serverId,
      lastMessageAt: channel.lastMessageAt ?? "",
      lastMessageId: channel.lastMessage?.id ?? 0,
    });
  }
  const knownServers = new Set([...knownChannels.values()].map((source) => source.serverId));
  const candidates: {
    server: ServerSummary;
    channelId: number | null;
    at: number;
    messageId: number;
    unread: number;
    mentions: number;
  }[] = [];
  for (const source of knownChannels.values()) {
    const server = serverById.get(source.serverId);
    const unread = unreadByChannel[source.channelId] ?? 0;
    const mentions = mentionsByChannel[source.channelId] ?? 0;
    if (!server || (!unread && !mentions) || isMuted(source.channelId, source.serverId)) continue;
    candidates.push({
      server,
      channelId: source.channelId,
      at: Date.parse(source.lastMessageAt) || 0,
      messageId: source.lastMessageId,
      unread,
      mentions,
    });
  }
  for (const server of servers) {
    if (knownServers.has(server.id) || isMuted(0, server.id)) continue;
    const unread = unreadByServer[server.id] ?? 0;
    const mentions = mentionsByServer[server.id] ?? 0;
    if (unread || mentions) candidates.push({ server, channelId: null, at: 0, messageId: 0, unread, mentions });
  }
  candidates.sort(
    (a, b) =>
      b.at - a.at || b.messageId - a.messageId || (b.channelId ?? 0) - (a.channelId ?? 0) || a.server.id - b.server.id,
  );
  if (!candidates.length) return null;
  const sourceVersions: Record<string, ServerUnreadSourceVersion> = {};
  for (const source of knownChannels.values()) {
    sourceVersions[`${source.serverId}/${source.channelId}`] = {
      at: Date.parse(source.lastMessageAt) || 0,
      messageId: source.lastMessageId,
    };
  }
  const unreadSources = candidates.map((source) => ({
    key: `${source.server.id}/${source.channelId ?? ""}`,
    serverId: source.server.id,
    channelId: source.channelId,
    at: source.at,
    messageId: source.messageId,
  }));
  for (const source of unreadSources) sourceVersions[source.key] = source;
  return {
    server: candidates[0].server,
    channelId: candidates[0].channelId,
    unread: candidates.reduce((sum, source) => sum + source.unread, 0),
    mentions: candidates.reduce((sum, source) => sum + source.mentions, 0),
    serverCount: new Set(candidates.map((source) => source.server.id)).size,
    sourceVersions,
    unreadSources,
  };
}
