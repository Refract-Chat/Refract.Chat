import { api } from "@refract-chat/sdk";

import { createKeyedStore } from "./dataStore.ts";

/**
 * How many new accounts wait for approval, for the administrators and
 * moderators who can approve them. Registration sends no socket event, so
 * PendingApprovalsBridge starts it for such a user and asks again while the
 * app is in view; reconnecting asks too. The approvals list puts the count it
 * has just fetched here, ahead of any background request still out.
 */
const PENDING = "pending";

const counts = createKeyedStore<typeof PENDING, number>();
/** while this user may approve accounts */
let active = false;
/** the newest request or count set here; an answer from before it is dropped */
let revision = 0;
let inFlight: Promise<void> | null = null;

function refresh(): Promise<void> {
  if (!active) return Promise.resolve();
  if (inFlight) return inFlight;
  const request = ++revision;
  const pending = api.admin
    .getPendingUsers()
    .then(({ users }) => {
      if (active && request === revision) counts.set(PENDING, users.length);
    })
    .catch(() => {
      // keep the last known count during a temporary connection failure
    })
    .finally(() => {
      if (inFlight === pending) inFlight = null;
    });
  inFlight = pending;
  return pending;
}

function refreshIfVisible() {
  if (active && document.visibilityState === "visible") void refresh();
}

/** a list just fetched, after an approval: newer than any background request */
function update(count: number) {
  if (!active) return;
  revision++;
  inFlight = null;
  counts.set(PENDING, count);
}

export const approvalStore = {
  subscribe: counts.subscribe,
  get: counts.get,

  /** this user may approve accounts: count them, and keep counting */
  start() {
    active = true;
    void refresh();
  },
  /** they no longer may, or signed out */
  stop() {
    active = false;
    revision++;
    inFlight = null;
    counts.delete(PENDING);
  },
  refreshIfVisible,
  update,

  events() {
    return { connect: refreshIfVisible };
  },

  /** on sign-out or account switch; PendingApprovalsBridge starts it again for whoever may approve */
  clear() {
    revision++;
    inFlight = null;
    counts.clear();
  },
};
