import {
  hasChannelPermission,
  type IActivitiesResponse,
  type IActivityResponse,
  type IActivitySessionResponse,
  type IApiResponse,
  type IChannelActivitiesResponse,
  type IPackagedActivitiesResponse,
} from "@refract-chat/sdk";

import database from "../../models";
import FederationActivities from "../federation/activities";
import { sendError, sendSuccess } from "../lib/responseHelper";
import ActivityService, {
  ACTIVITY_END_REFUSAL,
  ActivityValidationError,
  type ActivityRefusal,
} from "../services/activity";
import PermissionService from "../services/permission";

const { Channel } = database;

const refused = (value: unknown): value is ActivityRefusal =>
  !!value && typeof value === "object" && "code" in value && "status" in value;

/**
 * The channel of a request, when its call is another instance's to keep an
 * activity for: a voice channel of a server held there. Anything else of
 * another instance's (a conversation it owns) has no activities here yet.
 */
function hostedElsewhere(request, response): any | null | false {
  const channel = request.channel;
  if (!channel?.instanceId) return null;
  if (FederationActivities.elsewhere(channel)) return channel;
  sendError(response, "remote_object_readonly", undefined, 409);
  return false;
}

/** route params are checked here; who may call each is the router's middleware */
export default class ActivityController {
  static list = async (request, response, next) => {
    try {
      // the catalog a call in one channel opens from: its own instance's
      if (request.query.channelId !== undefined) {
        const channelId = Number(request.query.channelId);
        const channel = Number.isSafeInteger(channelId) ? await Channel.findByPk(channelId) : null;
        const permissions = channel
          ? await PermissionService.getUserChannelPermissions(channel.id, request.user!.id)
          : 0n;
        if (!channel || !hasChannelPermission(permissions, "view_channel")) {
          return sendError(response, "channel_not_found", undefined, 404);
        }
        if (FederationActivities.elsewhere(channel)) {
          const { activities, instance } = await FederationActivities.read(channel, request.user!.id, {
            catalog: true,
          });
          return sendSuccess<IChannelActivitiesResponse>(response, { activities: activities ?? [], instance });
        }
      }
      return sendSuccess<IActivitiesResponse>(response, { activities: await ActivityService.list() });
    } catch (error) {
      next(error);
    }
  };

  static packaged = async (request, response, next) => {
    try {
      return sendSuccess<IPackagedActivitiesResponse>(response, { activities: await ActivityService.packaged() });
    } catch (error) {
      next(error);
    }
  };

  static create = async (request, response, next) => {
    try {
      const activity = await ActivityService.create(request.body, request.user!.id);
      return sendSuccess<IActivityResponse>(response, { activity }, 201);
    } catch (error) {
      if (error instanceof ActivityValidationError) return sendError(response, "invalid_parameters", error.message);
      next(error);
    }
  };

  static update = async (request, response, next) => {
    try {
      const activityId = parseInt(request.params.activityId);
      if (isNaN(activityId)) return sendError(response, "invalid_parameters");
      const activity = await ActivityService.update(activityId, request.body);
      if (!activity) return sendError(response, "activity_not_found", undefined, 404);
      return sendSuccess<IActivityResponse>(response, { activity });
    } catch (error) {
      if (error instanceof ActivityValidationError) return sendError(response, "invalid_parameters", error.message);
      next(error);
    }
  };

  static refresh = async (request, response, next) => {
    try {
      const activityId = parseInt(request.params.activityId);
      if (isNaN(activityId)) return sendError(response, "invalid_parameters");
      const activity = await ActivityService.refresh(activityId);
      if (!activity) return sendError(response, "activity_not_found", undefined, 404);
      return sendSuccess<IActivityResponse>(response, { activity });
    } catch (error) {
      next(error);
    }
  };

  static remove = async (request, response, next) => {
    try {
      const activityId = parseInt(request.params.activityId);
      if (isNaN(activityId)) return sendError(response, "invalid_parameters");
      if (!(await ActivityService.remove(activityId))) return sendError(response, "activity_not_found", undefined, 404);
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  static getSession = async (request, response, next) => {
    try {
      const remote = hostedElsewhere(request, response);
      if (remote === false) return;
      const session = remote
        ? (await FederationActivities.read(remote, request.user!.id)).session
        : await ActivityService.getSession(parseInt(request.params.channelId));
      return sendSuccess<IActivitySessionResponse>(response, { session });
    } catch (error) {
      next(error);
    }
  };

  static start = async (request, response, next) => {
    try {
      const activityId = request.body?.activityId;
      if (!Number.isSafeInteger(activityId)) return sendError(response, "invalid_parameters", "Choose an activity.");
      const remote = hostedElsewhere(request, response);
      if (remote === false) return;
      if (remote) {
        const session = await FederationActivities.act(remote, request.user!.id, "start", activityId);
        return sendSuccess<IActivitySessionResponse>(response, { session });
      }
      const result = await ActivityService.start(parseInt(request.params.channelId), request.user!.id, activityId);
      if (refused(result)) return sendError(response, result.code, result.message, result.status);
      return sendSuccess<IActivitySessionResponse>(response, { session: result });
    } catch (error) {
      next(error);
    }
  };

  static end = async (request, response, next) => {
    try {
      const channelId = parseInt(request.params.channelId);
      const remote = hostedElsewhere(request, response);
      if (remote === false) return;
      if (remote) {
        const session = await FederationActivities.act(remote, request.user!.id, "end");
        return sendSuccess<IActivitySessionResponse>(response, { session });
      }
      const session = await ActivityService.getSession(channelId);
      if (session && !(await ActivityService.canEnd(session, request.user!.id))) {
        return sendError(response, "insufficient_permissions", ACTIVITY_END_REFUSAL, 403);
      }
      await ActivityService.end(channelId);
      return sendSuccess<IActivitySessionResponse>(response, { session: null });
    } catch (error) {
      next(error);
    }
  };

  static join = async (request, response, next) => {
    try {
      const remote = hostedElsewhere(request, response);
      if (remote === false) return;
      if (remote) {
        const session = await FederationActivities.act(remote, request.user!.id, "join");
        return sendSuccess<IActivitySessionResponse>(response, { session });
      }
      const result = await ActivityService.join(parseInt(request.params.channelId), request.user!.id);
      if (refused(result)) return sendError(response, result.code, result.message, result.status);
      return sendSuccess<IActivitySessionResponse>(response, { session: result });
    } catch (error) {
      next(error);
    }
  };

  static leave = async (request, response, next) => {
    try {
      const remote = hostedElsewhere(request, response);
      if (remote === false) return;
      const session = remote
        ? await FederationActivities.act(remote, request.user!.id, "leave")
        : await ActivityService.leave(parseInt(request.params.channelId), request.user!.id);
      return sendSuccess<IActivitySessionResponse>(response, { session });
    } catch (error) {
      next(error);
    }
  };
}
