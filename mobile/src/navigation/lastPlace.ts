import type { InitialState, NavigationState } from "@react-navigation/native";

/**
 * The part of where someone is that the next start returns to: the tab, and the
 * conversation open over it. Anything else on top is left out: a call stage would
 * join its call again, and a viewer or form has lost what it was opened with.
 * Null outside the signed-in screens.
 */
export function placeToRestore(state: NavigationState | undefined): InitialState | null {
  const main = state?.routes.find((route) => route.name === "Main");
  if (!state || !main) return null;
  const tab = main.state?.routes[main.state.index ?? 0];
  const routes: InitialState["routes"] = [{ name: "Main", state: tab ? { routes: [{ name: tab.name }] } : undefined }];
  const channel = state.routes.filter((route) => route.name === "Channel").at(-1);
  if (channel) {
    const { channelId, serverId } = channel.params as { channelId: number; serverId: number | null };
    routes.push({ name: "Channel", params: { channelId, serverId } });
  }
  return { routes };
}
