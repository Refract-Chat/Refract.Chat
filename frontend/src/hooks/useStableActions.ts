import { useRef, useState } from "react";

type Actions = Record<string, (...args: any[]) => any>;

/**
 * The same functions for the component's whole life, each running the latest
 * version passed in. For actions a context hands out: a provider's render
 * that changes no data leaves them as they were, so nothing that lists one
 * runs again for it. Not for functions read while rendering (getUser,
 * hasChannelPermission): their identity changing is how readers learn the
 * data behind them did.
 *
 * The latest versions are kept on render rather than in an effect, so a
 * child's layout effect that calls one in the same commit gets the new one.
 */
export function useStableActions<T extends Actions>(actions: T): T {
  const latest = useRef(actions);
  latest.current = actions;
  const [stable] = useState(() => {
    const wrapped: Actions = {};
    for (const key of Object.keys(actions)) {
      wrapped[key] = (...args: unknown[]) => latest.current[key](...args);
    }
    return wrapped as T;
  });
  return stable;
}
