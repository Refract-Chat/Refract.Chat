import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { IChannel, IChannelCategory } from "@refract-chat/sdk";

import { channelStore } from "../../lib/stores/channelStore";

/**
 * Permitted channel summaries, and the categories they sit in, for several
 * servers at once, without changing the user's selected server. They are
 * lib/stores/channelStore's, which the open server's and any split pane's
 * share, and which follows layout changes.
 *
 * Each server is asked for once, four at a time, so a list that grows,
 * shrinks or is filtered while typing only asks for servers not read yet. A
 * failed one is asked for again on `retry`.
 */
export function useShellServers(serverIds: number[]) {
  const key = [...new Set(serverIds)].sort((a, b) => a - b).join(",");
  const storeRevision = useSyncExternalStore(channelStore.subscribe, channelStore.revision);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  /** servers asked for or being asked for; a failure leaves, so a retry asks again */
  const requested = useRef(new Set<number>());
  const pending = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const ids = (key ? key.split(",").map(Number) : []).filter(
      (id) => !requested.current.has(id) && !channelStore.get(id).loaded,
    );
    if (ids.length === 0) return;
    ids.forEach((id) => requested.current.add(id));
    pending.current += ids.length;
    setLoading(true);
    let next = 0;
    const worker = async () => {
      while (mounted.current && next < ids.length) {
        const id = ids[next++];
        try {
          await channelStore.load(id);
        } catch {
          requested.current.delete(id);
        } finally {
          pending.current--;
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(ids.length, 4) }, worker)).then(() => {
      if (mounted.current && pending.current === 0) setLoading(false);
    });
  }, [key, revision]);

  // every server whose layout is held, the open one among them
  const { channels, categories, errors } = useMemo(() => {
    const channels: Record<number, readonly IChannel[]> = {};
    const categories: Record<number, readonly IChannelCategory[]> = {};
    const errors: Record<number, boolean> = {};
    channelStore.servers().forEach((id) => {
      const entry = channelStore.get(id);
      if (entry.loaded) {
        channels[id] = entry.channels;
        categories[id] = entry.categories;
      } else if (entry.failed) errors[id] = true;
    });
    return { channels, categories, errors };
    // `storeRevision` is what says a server's lists changed
  }, [storeRevision]);

  return { channels, categories, errors, loading, retry: () => setRevision((value) => value + 1) };
}
