import type { IServer, IServerRole, IUserFull, IUserSimple, IUserStatus } from "@refract-chat/sdk";

/**
 * A server's members as users, each with the status the live user list holds
 * for them: the server's own copies are from when it was loaded.
 */
export function serverMemberUsers(
  server: Pick<IServer, "members"> | undefined,
  liveMembers: readonly (IUserSimple | IUserFull)[],
): IUserFull[] {
  if (!server?.members) return [];
  const liveById = new Map(liveMembers.map((member) => [member.id, member as Partial<IUserFull>]));
  return server.members.flatMap((membership) => {
    const snapshot = membership.user;
    if (!snapshot) return [];
    const live = liveById.get(snapshot.id);
    return [
      {
        ...snapshot,
        activeStatus: live?.activeStatus ?? snapshot.activeStatus,
        statusMessage: live?.statusMessage ?? snapshot.statusMessage,
        statusEmoji: live?.statusEmoji ?? snapshot.statusEmoji,
      } as IUserFull,
    ];
  });
}

/**
 * How a server's member list is grouped: everyone online under the most
 * senior role they hold, each person once; online people with no role under
 * "Online"; everyone offline together at the end.
 *
 * A role's position is its seniority: lower is more authority, and the owner
 * is 0.
 */

type RoleLike = Pick<IServerRole, "id" | "name" | "position" | "color">;
type MemberLike = { id: number; activeStatus?: IUserStatus | null };

export interface MemberGroup<M> {
  /** the role's id, or "online" / "offline" */
  key: number | "online" | "offline";
  title: string;
  members: M[];
}

/** the most senior of a member's roles, or null when they hold none */
export function seniorRole<R extends RoleLike>(roles: readonly R[] | undefined): R | null {
  return (roles ?? []).reduce<R | null>(
    (senior, role) => (!senior || role.position < senior.position ? role : senior),
    null,
  );
}

/** the colour of a member's most senior role that has one, for their name */
export function roleNameColor(roles: readonly RoleLike[] | undefined): string | null {
  return seniorRole((roles ?? []).filter((role) => !!role.color))?.color ?? null;
}

export function groupMembersByRole<M extends MemberLike>(
  members: readonly M[],
  rolesByUserId: ReadonlyMap<number, readonly RoleLike[]>,
  compareMembers: (a: M, b: M) => number,
): MemberGroup<M>[] {
  const byRole = new Map<number, { role: RoleLike; members: M[] }>();
  const online: M[] = [];
  const offline: M[] = [];

  for (const member of members) {
    if (!member.activeStatus || member.activeStatus === "offline") {
      offline.push(member);
      continue;
    }
    const role = seniorRole(rolesByUserId.get(member.id));
    if (!role) {
      online.push(member);
      continue;
    }
    const group = byRole.get(role.id) ?? { role, members: [] };
    group.members.push(member);
    byRole.set(role.id, group);
  }

  const groups: MemberGroup<M>[] = [...byRole.values()]
    .sort((a, b) => a.role.position - b.role.position)
    .map(({ role, members: inRole }) => ({ key: role.id, title: role.name, members: inRole.sort(compareMembers) }));
  if (online.length) groups.push({ key: "online", title: "Online", members: online.sort(compareMembers) });
  if (offline.length) groups.push({ key: "offline", title: "Offline", members: offline.sort(compareMembers) });
  return groups;
}
