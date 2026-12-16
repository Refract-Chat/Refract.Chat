import { useEffect, useState } from "react";

import { channelStore } from "../lib/stores/channelStore";
import { roleStore } from "../lib/stores/roleStore";
import { useServerLayout } from "./useChannels";

/**
 * A server other than the open one, for a split view pane showing one of its
 * channels beside a direct message or another server, without changing which
 * server is open. Its channels (each with the permission mask the server
 * worked out for this user), roles and members are read from their stores by
 * its id (hooks/useChannels, hooks/useServers); this loads its channels and
 * roles into them.
 *
 * Nothing is fetched while `active` is false, and what was loaded is kept, so
 * a pane that reads from the open server for a moment does not empty. Its
 * channels and roles are read again each time it starts reading its own: the
 * stores follow the socket, but nothing catches channels up after a reconnect.
 */
export function useServerScope(serverId: number | null, active: boolean) {
  const layout = useServerLayout(serverId);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (serverId === null || !active) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      channelStore.load(serverId),
      // roles only colour names and fill role mentions; the channel works without them
      roleStore.load(serverId),
    ])
      // a failure shows as the layout's `failed`
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      setLoading(false);
    };
  }, [serverId, active, revision]);

  return {
    channels: layout.loaded ? layout.channels : null,
    loading,
    failed: layout.failed,
    retry: () => setRevision((value) => value + 1),
  };
}
