import assert from "node:assert/strict";
import { test } from "node:test";
import { StackRouter, TabRouter } from "@react-navigation/routers";
import { placeToRestore } from "../src/navigation/lastPlace.ts";

const TABS = ["Home", "Server", "Friends", "Settings"];
const options = (routeNames) => ({ routeNames, routeParamList: {}, routeGetIdList: {} });

function stateWith(tab, ...above) {
  const tabs = TabRouter({}).getInitialState(options(TABS));
  const routes = [
    { key: "main", name: "Main", state: { ...tabs, index: TABS.indexOf(tab) } },
    ...above.map((route, index) => ({ key: `above-${index}`, ...route })),
  ];
  return { routes, index: routes.length - 1 };
}

/** What navigation makes of the saved place on the next start. */
function reopen(state) {
  const saved = JSON.parse(JSON.stringify(placeToRestore(state)));
  const stack = StackRouter({}).getRehydratedState(saved, options(["Main", "Channel", "VoiceStage"]));
  const tabs = TabRouter({}).getRehydratedState(stack.routes[0].state, options(TABS));
  const top = stack.routes[stack.index];
  return { tab: tabs.routes[tabs.index].name, screen: top.name, params: top.params };
}

test("reopening returns to the tab last open", () => {
  assert.deepEqual(reopen(stateWith("Server")), { tab: "Server", screen: "Main", params: undefined });
});

test("reopening returns to the conversation, over its tab and without repeating a jump", () => {
  const channel = { name: "Channel", params: { channelId: 5, serverId: 2, jumpTo: 90 } };
  assert.deepEqual(reopen(stateWith("Server", channel)), {
    tab: "Server",
    screen: "Channel",
    params: { channelId: 5, serverId: 2 },
  });
});

test("a call stage is not reopened, so starting the app never joins a call", () => {
  const channel = { name: "Channel", params: { channelId: 5, serverId: null } };
  const stage = { name: "VoiceStage", params: { channelId: 5, join: true } };
  assert.equal(reopen(stateWith("Friends", channel, stage)).screen, "Channel");
  assert.equal(reopen(stateWith("Friends", stage)).screen, "Main");
});

test("signed-out screens are not saved", () => {
  assert.equal(placeToRestore({ routes: [{ key: "login", name: "Login" }], index: 0 }), null);
  assert.equal(placeToRestore(undefined), null);
});
