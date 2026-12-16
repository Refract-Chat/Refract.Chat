import type { IChannelLiveUser } from "@refract-chat/sdk";

/** this instance's user ids, by the GUID that names each person on every instance */
export type UserGuids = ReadonlyMap<string, number>;

type Person = { id: number; guid?: string | null } | null | undefined;

/**
 * Everyone given, by GUID. Answers with `held` itself when nobody's id changed,
 * so what is worked out from it holds still while statuses and names change.
 */
export function userGuids(people: Iterable<Person>, held: UserGuids): UserGuids {
  const next = new Map<string, number>();
  for (const person of people) if (person?.guid) next.set(person.guid, person.id);
  if (next.size === held.size && [...next].every(([guid, id]) => held.get(guid) === id)) return held;
  return next;
}

/**
 * Who someone in a call is on this instance, from their voice identity, which
 * is their GUID. As the web's useCallPeople: the people this account knows
 * first, then the call's own list, which names whoever just joined.
 *
 * Never from the user id in their voice token. That is their id on the instance
 * hosting the call, and in a server or conversation from another instance the
 * same number is somebody else here.
 */
export function callUserId(
  identity: string,
  userIdByGuid: (guid: string) => number | null,
  roster: readonly Pick<IChannelLiveUser, "id" | "guid">[],
): number | null {
  return userIdByGuid(identity) ?? roster.find((entry) => entry.guid === identity)?.id ?? null;
}
