import { guidInstance } from "@refract-chat/sdk";
import { Op } from "sequelize";
import database from "../../models";
import storage from "../redis/redis";
import UserService from "../services/user";
import { appLogger } from "../middleware/logging";
import FederationClient from "./client";
import FederationPolicy from "./policy";
import { applyFederatedPresence, expireFederatedPresence } from "./presenceState";

const REFRESH_SECONDS = 60;
const pending = new Set<Promise<void>>();

/** Member lists remain available while remote presence catches up by socket event. */
export function refreshMemberPresence(viewerId: number, userIds: number[]): void {
  const work = refreshPresenceForViewer(viewerId, true, userIds)
    .catch((error) => {
      appLogger.debug("[federation] member presence refresh failed", { error: error?.message });
    })
    .finally(() => pending.delete(work));
  pending.add(work);
}

export async function waitForPresenceRefreshes(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

/** A relationship is checked on both instances; a guessed GUID cannot reveal someone's presence. */
export async function refreshRemotePresence(viewerId: number, userId: number): Promise<void> {
  const [viewer, user] = await Promise.all([database.User.findByPk(viewerId), database.User.findByPk(userId)]);
  if (!viewer || viewer.instanceId || !user?.instanceId || !(await UserService.canViewUserStatus(viewerId, userId)))
    return;
  const domain = guidInstance(user.guid);
  if (!FederationPolicy.isAllowed(domain)) {
    await expireFederatedPresence({ id: user.instanceId }, user.guid, 0);
    return;
  }
  if (!(await storage.federation.throttle(`presence-refresh:${user.guid}`, REFRESH_SECONDS))) return;
  try {
    const snapshot = await FederationClient.request(
      domain!,
      "GET",
      `/users/${encodeURIComponent(user.guid)}/presence`,
      {
        actor: viewer.guid,
        expect: "presence",
      },
    );
    if (snapshot.presence.userGuid !== user.guid) {
      await expireFederatedPresence({ id: user.instanceId }, user.guid);
      return;
    }
    await applyFederatedPresence({ id: user.instanceId }, snapshot.presence, snapshot.updatedAt);
  } catch (error: any) {
    await expireFederatedPresence({ id: user.instanceId }, user.guid, error?.status === 403 ? 0 : undefined);
    appLogger.debug("[federation] could not refresh presence", { userId, error: error?.message });
  }
}

/** Refresh the contacts of a connected local viewer, also discovering members admitted since their last check. */
export async function refreshPresenceForViewer(viewerId: number, force = false, userIds?: number[]): Promise<void> {
  if (!force && !(await storage.federation.throttle(`presence-viewer:${viewerId}`, REFRESH_SECONDS))) return;
  const ids = userIds ? new Set(userIds) : await UserService.getUsersForLiveStatusEvent(viewerId, true);
  if (!ids.size) return;
  const remote = await database.User.findAll({
    where: { id: [...ids], instanceId: { [Op.ne]: null } },
    attributes: ["id"],
  });
  // Bound outgoing concurrency when a large server introduces many remote members.
  for (let offset = 0; offset < remote.length; offset += 4)
    await Promise.all(remote.slice(offset, offset + 4).map((user: any) => refreshRemotePresence(viewerId, user.id)));
}
