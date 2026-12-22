import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api, type IChannel, type IServerRole, type IUserSimple } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { mentionCandidates, type MentionCandidate } from "../lib/mentionDraft";

// how long the people and roles loaded for a conversation's picker are used before they are asked for again
const FRESH_MS = 60_000;

interface Loaded {
  channelId: number;
  at: number;
  members: IUserSimple[] | null;
  roles: IServerRole[] | null;
}

/**
 * What the composer offers after an `@`, as the web works it out: everyone and
 * the channel with `mention_everyone`, the server's roles with `mention_roles`,
 * and the people who can see the channel.
 *
 * Until `load` has fetched who can see the channel and the server's roles, the
 * server's members and the roles they hold stand in for them.
 */
export function useMentionCandidates(
  channel: IChannel | undefined,
  serverId: number | null,
): { candidates: MentionCandidate[]; load: () => void } {
  const { servers, can, displayName } = useData();
  const server = serverId === null ? undefined : servers.find((entry) => entry.id === serverId);
  const everyone = can("mention_everyone", channel);
  const roleMentions = !!server && can("mention_roles", channel);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const loadingRef = useRef(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const channelId = channel?.id ?? null;
  const loadedHere = loaded?.channelId === channelId ? loaded : null;
  const load = useCallback(() => {
    if (channelId === null || serverId === null || loadingRef.current) return;
    if (loadedHere && Date.now() - loadedHere.at < FRESH_MS) return;
    loadingRef.current = true;
    void Promise.allSettled([
      api.channel.getChannelMembers(channelId),
      roleMentions ? api.role.listServerRoles(serverId) : Promise.resolve(null),
    ]).then(([members, roles]) => {
      loadingRef.current = false;
      if (!aliveRef.current) return;
      setLoaded({
        channelId,
        // what failed is asked for again with the next @
        at: members.status === "fulfilled" && roles.status === "fulfilled" ? Date.now() : 0,
        members: members.status === "fulfilled" ? members.value.members : (loadedHere?.members ?? null),
        roles: roles.status === "fulfilled" && roles.value ? roles.value.roles : (loadedHere?.roles ?? null),
      });
    });
  }, [channelId, serverId, roleMentions, loadedHere]);

  const candidates = useMemo(() => {
    if (!channel) return [];
    let users: IUserSimple[];
    let roles: IServerRole[] = [];
    if (server) {
      users = loadedHere?.members ?? (server.members ?? []).map((member) => member.user);
      if (roleMentions) {
        const held = new Map<number, IServerRole>();
        for (const member of server.members ?? []) for (const role of member.roles ?? []) held.set(role.id, role);
        roles = [...(loadedHere?.roles ?? held.values())].sort((a, b) => a.position - b.position);
      }
    } else {
      users = (channel.members ?? []).map((member) => member.user);
    }
    const named = users
      .map((user) => ({ user, name: displayName(user.id, serverId, user) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return mentionCandidates({ everyone, roles, users: named });
  }, [channel, server, serverId, loadedHere, roleMentions, everyone, displayName]);

  return { candidates, load };
}
