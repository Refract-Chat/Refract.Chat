import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, toApiErrorResponse, type IPushDevice } from "@refract-chat/sdk";

/**
 * The phones registered for this account's push notifications, loaded each
 * time `enabled` turns on and null until they answer. Settings counts them on
 * the Mobile tab while any Notifications tab is open, so the list is loaded
 * there rather than by the tab itself.
 */
export function usePushDevices(enabled: boolean) {
  const [devices, setDevices] = useState<IPushDevice[] | null>(null);
  // an answer for an earlier load, or one arriving after Notifications closed, is dropped
  const generation = useRef(0);

  const reload = useCallback(async () => {
    const current = ++generation.current;
    try {
      const { devices } = await api.notifications.getDevices();
      if (generation.current === current) setDevices(devices);
    } catch (error) {
      if (generation.current !== current) return;
      setDevices((shown) => shown ?? []);
      toast.error(toApiErrorResponse(error).message || "Your devices could not be loaded.");
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reload();
    return () => {
      generation.current++;
      setDevices(null);
    };
  }, [enabled, reload]);

  return { devices, reload };
}
