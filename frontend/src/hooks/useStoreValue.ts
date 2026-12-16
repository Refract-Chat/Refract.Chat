import { useCallback, useSyncExternalStore } from "react";

interface ReadableStore<K, V> {
  subscribe(listener: () => void): () => void;
  get(key: K): V;
}

/**
 * One entry of a data store (lib/stores), kept current: the component renders
 * again only when that entry changes. Without a key it reads `empty`, which
 * must be a constant, as must whatever the store returns for nothing.
 */
export function useStoreValue<K, V>(store: ReadableStore<K, V>, key: K | null | undefined): V | undefined;
export function useStoreValue<K, V>(store: ReadableStore<K, V>, key: K | null | undefined, empty: V): V;
export function useStoreValue<K, V>(store: ReadableStore<K, V>, key: K | null | undefined, empty?: V) {
  const getSnapshot = useCallback(() => (key == null ? empty : store.get(key)), [store, key, empty]);
  return useSyncExternalStore(store.subscribe, getSnapshot);
}
