import { createKeyedStore } from "./dataStore.ts";

/**
 * What the app as a whole is doing, apart from the data it holds
 * (lib/stores/*) and what is open (lib/stores/selectionStore): the startup
 * load of the workspace, and the load of the server just opened. DataBootstrap
 * runs both and reports here; readers show a spinner, an error and a retry.
 */
export interface LoadStatus {
  loading: boolean;
  error: string | null;
  /** bumped by `retry`, which runs the load again */
  version: number;
}

// the workspace is loading until DataBootstrap says otherwise
const STARTING: LoadStatus = { loading: true, error: null, version: 0 };
const IDLE: LoadStatus = { loading: false, error: null, version: 0 };

type Load = "startup" | "server";

const status = createKeyedStore<Load, LoadStatus>(
  (a, b) => a.loading === b.loading && a.error === b.error && a.version === b.version,
);

function loadStatus(load: Load, initial: LoadStatus) {
  const get = () => status.get(load) ?? initial;
  return {
    get,
    set: (changes: Partial<Omit<LoadStatus, "version">>) => status.set(load, { ...get(), ...changes }),
    /** run the load again */
    retry: () => status.set(load, { ...get(), version: get().version + 1 }),
  };
}

export const appStore = {
  subscribe: status.subscribe,
  /** the workspace's first load: instance, emoji, servers, conversations and friends */
  startup: loadStatus("startup", STARTING),
  /** the open server's channels, roles and calls */
  serverLoad: loadStatus("server", IDLE),

  // nothing in the socket reports these
  events: () => ({}),

  /** on sign-out or account switch */
  clear() {
    status.clear();
  },
};
