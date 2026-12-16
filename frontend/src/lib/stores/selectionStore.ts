import { createKeyedStore } from "./dataStore.ts";

/**
 * Which server and channel are open. How the open server's load is going is
 * lib/stores/appStore's. A split pane shows another conversation through
 * hooks/useSelection's scope, without changing what is open here.
 *
 * `selectServer` and `selectChannel` are what people do; DataBootstrap, which
 * owns what follows from it (history read afresh, the badge on the way
 * in), hears of each through `onSelect` before it happens. Either ends any
 * consent to an 18+ channel's warning (`nsfwConsent`). Its own
 * moves - the first channel of a server just opened, a channel that went
 * away - use `setServer` and `setChannel`, which tell no one.
 */
export interface Selection {
  serverId: number | null;
  channelId: number | null;
}

export interface SelectChange {
  serverId?: number | null;
  channelId?: number | null;
  /** read the channel's history afresh rather than from what is held */
  refreshHistory?: boolean;
}

const NOTHING_OPEN: Selection = { serverId: null, channelId: null };
const OPEN = "open";

const open = createKeyedStore<typeof OPEN, Selection>(
  (a, b) => a.serverId === b.serverId && a.channelId === b.channelId,
);

// the 18+ channel whose warning was accepted, for as long as it stays open
const consent = createKeyedStore<typeof OPEN, number>();

type SelectListener = (change: SelectChange) => void;
let selectListener: SelectListener | null = null;

const get = () => open.get(OPEN) ?? NOTHING_OPEN;

function setServer(serverId: number | null) {
  open.set(OPEN, { ...get(), serverId });
}

function setChannel(channelId: number | null) {
  open.set(OPEN, { ...get(), channelId });
}

export const selectionStore = {
  subscribe: open.subscribe,
  /** what is open, the same object until it changes */
  get,
  serverId: () => get().serverId,
  channelId: () => get().channelId,

  /** someone opened a server */
  selectServer(serverId: number | null) {
    selectListener?.({ serverId });
    consent.delete(OPEN);
    setServer(serverId);
  },
  /** someone opened a channel or conversation */
  selectChannel(channelId: number | null, options?: { refreshHistory?: boolean }) {
    selectListener?.({ channelId, refreshHistory: options?.refreshHistory });
    consent.delete(OPEN);
    setChannel(channelId);
  },
  /** accepting the open channel's 18+ warning, which lasts until something else is opened (hooks/useNsfwGate) */
  nsfwConsent: {
    subscribe: consent.subscribe,
    get: (): number | null => consent.get(OPEN) ?? null,
    accept: (channelId: number) => consent.set(OPEN, channelId),
  },
  /** DataBootstrap's own moves, which no one needs telling of */
  setServer,
  setChannel,

  onSelect(listener: SelectListener): () => void {
    selectListener = listener;
    return () => {
      if (selectListener === listener) selectListener = null;
    };
  },

  // nothing in the socket says what is open here
  events: () => ({}),

  /** on sign-out or account switch: the next account opens its own place */
  clear() {
    open.clear();
    consent.clear();
  },
};
