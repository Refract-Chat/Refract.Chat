import type { SocketEventValue } from "@refract-chat/sdk";

/**
 * What every data store shares: the session it answers for, the socket
 * events it follows, and the keyed values `useSyncExternalStore` reads. See
 * website/src/docs/internals/frontend/data-stores.md.
 */

/** who the stores are holding data for */
export interface StoreSession {
  userId: number | null;
}

/** what a store does with each socket event it follows */
export type StoreEvents = Partial<Record<SocketEventValue | "connect", (payload: any) => void>>;

/** a store fed by the socket; DataStoresBridge registers every one listed in lib/stores/index.ts */
export interface DataStore {
  /** the socket events it follows, for this session; asked again when the session changes */
  events(session: StoreSession): StoreEvents;
  /** sign-out or account switch: nothing held belongs to the next session */
  clear(): void;
}

export interface KeyedStore<K, V> {
  subscribe(listener: () => void): () => void;
  get(key: K): V | undefined;
  has(key: K): boolean;
  /** from least to most recently changed */
  keys(): K[];
  /** stores a value; one the same as what is held changes nothing and tells no one */
  set(key: K, value: V): void;
  delete(key: K): void;
  /** several changes, one notification */
  batch(change: () => void): void;
  /** empties it, and puts every request sent before it out of date (see `generation`) */
  clear(): void;
  /** bumped by clear(): an answer to a request sent under another generation is dropped */
  readonly generation: number;
}

/** stores told of a change while one socket event was being applied (see `batchStores`) */
let applying = 0;
const changedWhileApplying = new Set<() => void>();

/**
 * Apply several stores' changes, then tell each store's readers once. The
 * dispatcher (lib/stores/dispatch) runs every store's handler for one socket
 * event inside this, so an event several stores follow renders once.
 */
export function batchStores(change: () => void): void {
  applying++;
  try {
    change();
  } finally {
    applying--;
    if (applying === 0 && changedWhileApplying.size > 0) {
      const notify = [...changedWhileApplying];
      changedWhileApplying.clear();
      notify.forEach((tell) => tell());
    }
  }
}

/**
 * Values by key, with the listeners `useSyncExternalStore` needs. Values are
 * replaced rather than changed, and `same` decides when a new one is no change
 * at all, so readers only render for real changes.
 */
export function createKeyedStore<K, V>(same: (a: V, b: V) => boolean = Object.is): KeyedStore<K, V> {
  const values = new Map<K, V>();
  const listeners = new Set<() => void>();
  let generation = 0;
  let batching = 0;
  let pending = false;

  const tell = () => listeners.forEach((listener) => listener());
  const changed = () => {
    if (batching > 0) pending = true;
    else if (applying > 0) changedWhileApplying.add(tell);
    else tell();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: (key) => values.get(key),
    has: (key) => values.has(key),
    keys: () => [...values.keys()],
    set(key, value) {
      if (values.has(key) && same(values.get(key) as V, value)) return;
      // re-inserted, so keys() runs from least to most recently changed
      values.delete(key);
      values.set(key, value);
      changed();
    },
    delete(key) {
      if (values.delete(key)) changed();
    },
    batch(change) {
      batching++;
      try {
        change();
      } finally {
        batching--;
        if (batching === 0 && pending) {
          pending = false;
          changed();
        }
      }
    },
    clear() {
      generation++;
      if (values.size === 0) return;
      values.clear();
      changed();
    },
    get generation() {
      return generation;
    },
  };
}
