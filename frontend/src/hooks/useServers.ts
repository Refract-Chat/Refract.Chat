import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { IServerRole } from "@refract-chat/sdk";

import { expiryTimerDelay } from "../lib/expiryTimer";
import { NO_ROLES, roleStore } from "../lib/stores/roleStore";
import { NO_MEMBERS, serverMemberStore, type ServerMember } from "../lib/stores/serverMemberStore";
import { serverStore, type ServerRecord } from "../lib/stores/serverStore";
import { useStoreValue } from "./useStoreValue";

/** every server this user is in; renders again only when one of them changes, not for their members */
export function useServers(): readonly ServerRecord[] {
  return useSyncExternalStore(serverStore.subscribe, serverStore.all);
}

/** one server; renders again only when it changes */
export function useServer(serverId: number | null | undefined): ServerRecord | undefined {
  const getSnapshot = useCallback(() => (serverId == null ? undefined : serverStore.get(serverId)), [serverId]);
  return useSyncExternalStore(serverStore.subscribe, getSnapshot);
}

/** a server's roles, as its settings list them; none until DataBootstrap or the settings have read them */
export function useServerRoles(serverId: number | null | undefined): readonly IServerRole[] {
  return useStoreValue(roleStore, serverId, NO_ROLES);
}

/** a server's members, without the people: read those with hooks/useUsers */
export function useServerMemberList(serverId: number | null | undefined): readonly ServerMember[] {
  return useStoreValue(serverMemberStore, serverId, NO_MEMBERS);
}

/** one member of a server, or undefined when they are not in it */
export function useServerMember(
  serverId: number | null | undefined,
  userId: number | null | undefined,
): ServerMember | undefined {
  const getSnapshot = useCallback(
    () => (serverId == null || userId == null ? undefined : serverMemberStore.member(serverId, userId)),
    [serverId, userId],
  );
  return useSyncExternalStore(serverMemberStore.subscribe, getSnapshot);
}

/** when this member's timeout ends (epoch ms), or null when they are not timed out; renders again as it runs out */
export function useMemberTimeout(
  serverId: number | null | undefined,
  userId: number | null | undefined,
): number | null {
  const member = useServerMember(serverId, userId);
  const until = member?.timeoutUntil ? Date.parse(member.timeoutUntil) : NaN;

  // a timeout ends on its own with no event to say so
  const [, setExpired] = useState(0);
  useEffect(() => {
    const delay = expiryTimerDelay(until, Date.now());
    if (delay === null) return;
    const timer = setTimeout(() => setExpired((tick) => tick + 1), delay);
    return () => clearTimeout(timer);
  }, [until]);

  return Number.isFinite(until) && until > Date.now() ? until : null;
}
