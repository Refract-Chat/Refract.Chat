import { api, FriendshipStatus, SocketEventType, type IFriendship, type IUserSimple } from "@refract-chat/sdk";

import { createKeyedStore, type StoreSession } from "./dataStore.ts";
import { userStore, type UserMark } from "./userStore.ts";

/**
 * This user's friendships, in four lists: friends, requests they were sent,
 * requests they sent, and people they blocked. A row keeps the other
 * person's id; the person is lib/stores/userStore's, which every list read
 * here adds them to, so a friend is drawn the same as anywhere else and a
 * rename shows without these lists changing.
 *
 * Read on startup (DataBootstrap) and after each change made here
 * (lib/friendActions); the socket brings requests, acceptances and removals
 * made elsewhere.
 */
export type FriendRow = Omit<IFriendship, "user"> & {
  /** the other person, whoever asked */
  userId: number;
};
export type FriendList = "friends" | "incoming" | "outgoing" | "blocked";

export const NO_FRIENDS: readonly FriendRow[] = [];

// a list read again with the same rows keeps the array readers hold
const lists = createKeyedStore<FriendList, readonly FriendRow[]>((a, b) => JSON.stringify(a) === JSON.stringify(b));
type RowsUpdate = (rows: readonly FriendRow[]) => readonly FriendRow[];
/** changes made here while a read is out, replayed over its answer so an older answer does not undo them */
const changeLog: { seq: number; list: FriendList; update: RowsUpdate }[] = [];
let changeSeq = 0;
let readsInFlight = 0;
let sessionUserId: number | null = null;

const get = (list: FriendList): readonly FriendRow[] => lists.get(list) ?? NO_FRIENDS;

function rowOf(friendship: IFriendship): FriendRow | null {
  const { user, ...row } = friendship;
  const other =
    user?.id ?? (friendship.initiatorId === sessionUserId ? friendship.recipientId : friendship.initiatorId);
  return other ? { ...row, userId: other } : null;
}

function set(list: FriendList, rows: readonly FriendRow[]) {
  lists.set(list, rows.length > 0 ? rows : NO_FRIENDS);
}

function change(list: FriendList, update: RowsUpdate) {
  if (readsInFlight > 0) changeLog.push({ seq: ++changeSeq, list, update });
  const previous = get(list);
  const next = update(previous);
  if (next !== previous) set(list, next);
}

/** rows as an answer listed them, with changes made since it was asked for; the people go to lib/stores/userStore */
function fill(entries: Partial<Record<FriendList, IFriendship[] | undefined>>, since: UserMark, askedAt: number) {
  const all = Object.values(entries).flatMap((rows) => rows ?? []);
  userStore.add(
    all.map((row) => row.user),
    since,
  );
  lists.batch(() => {
    (Object.keys(entries) as FriendList[]).forEach((list) => {
      const rows = (entries[list] ?? []).flatMap((row) => rowOf(row) ?? []);
      set(
        list,
        changeLog.reduce<readonly FriendRow[]>(
          (next, entry) => (entry.seq > askedAt && entry.list === list ? entry.update(next) : next),
          rows,
        ),
      );
    });
  });
}

/**
 * Read lists, dropping the answer if a sign-out came first. An acceptance or
 * removal that arrived while the read was out is replayed over its answer,
 * which may have been worked out before it.
 */
async function read(request: () => Promise<Partial<Record<FriendList, IFriendship[]>>>) {
  const requestGeneration = lists.generation;
  const since = userStore.mark();
  const askedAt = changeSeq;
  readsInFlight++;
  try {
    const answer = await request();
    if (requestGeneration === lists.generation) fill(answer, since, askedAt);
  } finally {
    readsInFlight--;
    if (readsInFlight === 0) changeLog.length = 0;
  }
}

/** the accepted friends; throws when the request fails */
function loadFriends(): Promise<void> {
  return read(async () => ({ friends: (await api.friends.getFriends()).friendships ?? [] }));
}

/** requests both ways and blocks; throws when a request fails */
function loadRequests(): Promise<void> {
  return read(async () => {
    const [incoming, outgoing, blocked] = await Promise.all([
      api.friends.getIncomingFriendRequests(),
      api.friends.getOutgoingFriendRequests(),
      api.friends.getBlockedUsers(),
    ]);
    return { incoming: incoming.requests ?? [], outgoing: outgoing.requests ?? [], blocked: blocked.blocked ?? [] };
  });
}

async function refreshFriends(): Promise<void> {
  try {
    await loadFriends();
  } catch (error) {
    console.error("failed to reload friendships", error);
  }
}

async function refreshRequests(): Promise<void> {
  try {
    await loadRequests();
  } catch (error) {
    console.error("Failed to load friend requests:", error);
  }
}

/** whether a row is with this person, from either side */
const involves = (row: FriendRow, userId: number) =>
  row.userId === userId || row.initiatorId === userId || row.recipientId === userId;

/**
 * The row between this user and someone else. Every relationship action the
 * server exposes is keyed by friendship id rather than user id, so the row
 * has to be found first.
 */
function findWith(userId: number): FriendRow | undefined {
  return get("friends").find((row) => row.userId === userId) ?? get("outgoing").find((row) => row.userId === userId);
}

const withoutUser = (userId: number) => (rows: readonly FriendRow[]) =>
  rows.some((row) => row.userId === userId) ? rows.filter((row) => row.userId !== userId) : rows;

function events({ userId }: StoreSession) {
  sessionUserId = userId;
  return {
    // a request was accepted - either way round, both are told
    [SocketEventType.FRIEND_ACCEPT]: (data: { friendshipId?: number; friend?: IUserSimple }) => {
      const friendshipId = Number(data?.friendshipId);
      const friend = data?.friend;
      if (!friendshipId || !friend?.id) return;
      userStore.add([friend]);
      const now = new Date().toISOString();
      lists.batch(() => {
        change("friends", (rows) =>
          rows.some((row) => row.userId === friend.id)
            ? rows
            : [
                ...rows,
                {
                  id: friendshipId,
                  userId: friend.id,
                  initiatorId: 0,
                  recipientId: 0,
                  status: FriendshipStatus.ACCEPTED,
                  createdAt: now,
                  updatedAt: now,
                },
              ],
        );
        change("incoming", withoutUser(friend.id));
        change("outgoing", withoutUser(friend.id));
      });
    },
    // someone asked this user to be friends
    [SocketEventType.FRIEND_REQUEST]: (data: { friendshipId?: number; initiator?: IUserSimple }) => {
      const friendshipId = Number(data?.friendshipId);
      const initiator = data?.initiator;
      if (!friendshipId || !initiator?.id) return;
      userStore.add([initiator]);
      const now = new Date().toISOString();
      change("incoming", (rows) =>
        rows.some((row) => row.userId === initiator.id)
          ? rows
          : [
              ...rows,
              {
                id: friendshipId,
                userId: initiator.id,
                initiatorId: initiator.id,
                recipientId: sessionUserId ?? 0,
                status: FriendshipStatus.PENDING,
                createdAt: now,
                updatedAt: now,
              },
            ],
      );
    },
    // unfriended, or a request withdrawn or turned down
    [SocketEventType.FRIEND_REMOVE]: (data: { userId?: number }) => {
      const otherId = Number(data?.userId);
      if (!otherId) return;
      lists.batch(() => {
        change("friends", withoutUser(otherId));
        change("incoming", withoutUser(otherId));
        change("outgoing", withoutUser(otherId));
      });
    },
  };
}

export const friendStore = {
  subscribe: lists.subscribe,
  /** one list, the same array until it changes */
  get,
  /** whether a row is with this person, from either side */
  involves,
  findWith,
  loadFriends,
  loadRequests,
  refreshFriends,
  refreshRequests,
  /** take a friend out at once; the read that follows the request settles it */
  removeFriend: (friendshipId: number) =>
    change("friends", (rows) =>
      rows.some((row) => row.id === friendshipId) ? rows.filter((row) => row.id !== friendshipId) : rows,
    ),
  events,

  /** on sign-out or account switch, or when the startup load fails */
  clear() {
    lists.clear();
    changeLog.length = 0;
  },
};
