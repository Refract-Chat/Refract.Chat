import { useSyncExternalStore } from "react";

import { appStore, type LoadStatus } from "../lib/stores/appStore";

/** the workspace's first load: a spinner, an error and a retry for the whole app */
export function useStartupStatus(): LoadStatus {
  return useSyncExternalStore(appStore.subscribe, appStore.startup.get);
}

/** the open server's load: its channels, roles and calls being read */
export function useServerLoad(): LoadStatus {
  return useSyncExternalStore(appStore.subscribe, appStore.serverLoad.get);
}
