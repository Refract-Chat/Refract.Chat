import { IFederationActivity, SocketEventType } from "@refract-chat/sdk";

import database from "../../../models";
import redisStorage from "../../redis/redis";
import SocketService from "../../services/socket";
import FederationServers from "../servers";
import FederationSoundboard from "../soundboard";
import ServerInviteService from "../../services/serverInvite";

const { Server } = database;

/** Servers another instance owns and some of our users are in. */
export default {
  "server.soundboard.updated": async (activity: IFederationActivity<"server.soundboard.updated">, instance: any) => {
    await FederationSoundboard.apply(instance, activity.payload);
  },
  "server.invite.updated": async (activity: IFederationActivity<"server.invite.updated">, instance: any) => {
    await ServerInviteService.applyUpdate(instance, activity.payload.invite);
  },
  /** an event in its calendar changed: our members' apps ask its owner for the calendar again */
  "server.calendar.updated": async (activity: IFederationActivity<"server.calendar.updated">, instance: any) => {
    const { serverGuid, eventId, change } = activity.payload;
    const server = await Server.findOne({ where: { guid: serverGuid, instanceId: instance.id }, attributes: ["id"] });
    if (!server) return;
    await SocketService.emitToServer(server.id, SocketEventType.CALENDAR_UPDATED, {
      serverId: server.id,
      eventId,
      change,
    });
  },
  "server.snapshot": async (activity: IFederationActivity<"server.snapshot">, instance: any) => {
    // sent before the server was deleted, and arriving after
    if (await redisStorage.federation.isTombstoned(activity.payload.snapshot.server.guid)) return;
    await FederationServers.applySnapshot(instance, activity.payload.snapshot);
  },

  "server.removed": async (activity: IFederationActivity<"server.removed">, instance: any) => {
    const { serverGuid, userGuids } = activity.payload;
    if (userGuids === null) await redisStorage.federation.tombstone(serverGuid);
    await FederationServers.removeMembers(instance, serverGuid, userGuids);
  },
};
