import ModerationService, { ModerationError } from "../services/moderation";

import { sendSuccess, sendError } from "../lib/responseHelper";
import {
  IApiResponse,
  IModerationNoticesResponse,
  IServerBanResponse,
  IServerBansResponse,
  ITimeoutMemberResponse,
} from "@refract-chat/sdk";

/** route params arrive as strings; anything but a whole number becomes NaN and fails validation */
const toId = (value: unknown) => (typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN);

export default class ModerationController {
  /** messages from moderators the current user has not acknowledged */
  static listNotices = async (request, response, next) => {
    try {
      const notices = await ModerationService.listNotices(request.user.id);
      return sendSuccess<IModerationNoticesResponse>(response, { notices });
    } catch (error) {
      next(error);
    }
  };

  static acknowledgeNotice = async (request, response, next) => {
    try {
      const found = await ModerationService.acknowledgeNotice(request.user.id, toId(request.params.noticeId));
      if (!found) return sendError(response, "not_found", undefined, 404);
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  static timeoutMember = async (request, response, next) => {
    try {
      const timeoutUntil = await ModerationService.timeout(
        request.user.id,
        toId(request.params.serverId),
        toId(request.params.userId),
        request.body?.durationSeconds,
        request.body?.message,
      );
      return sendSuccess<ITimeoutMemberResponse>(response, { timeoutUntil: timeoutUntil.toISOString() });
    } catch (error) {
      if (error instanceof ModerationError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  static removeTimeout = async (request, response, next) => {
    try {
      await ModerationService.removeTimeout(
        request.user.id,
        toId(request.params.serverId),
        toId(request.params.userId),
      );
      return sendSuccess<ITimeoutMemberResponse>(response, { timeoutUntil: null });
    } catch (error) {
      if (error instanceof ModerationError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  static disconnectFromVoice = async (request, response, next) => {
    try {
      await ModerationService.disconnectFromVoice(
        request.user.id,
        toId(request.params.channelId),
        toId(request.params.userId),
        request.body?.message,
      );
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      if (error instanceof ModerationError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  static banMember = async (request, response, next) => {
    try {
      const { message, note, durationSeconds, hideMessagesSeconds } = request.body ?? {};
      await ModerationService.ban(request.user.id, toId(request.params.serverId), toId(request.params.userId), {
        message,
        note,
        durationSeconds,
        hideMessagesSeconds,
      });
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      if (error instanceof ModerationError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  static listBans = async (request, response, next) => {
    try {
      const bans = await ModerationService.listBans(request.user.id, toId(request.params.serverId));
      return sendSuccess<IServerBansResponse>(response, { bans });
    } catch (error) {
      if (error instanceof ModerationError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  static unbanMember = async (request, response, next) => {
    try {
      await ModerationService.unban(request.user.id, toId(request.params.serverId), toId(request.params.userId), {
        unhideMessages: request.query?.unhideMessages === "true",
      });
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      if (error instanceof ModerationError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  static updateBanNote = async (request, response, next) => {
    try {
      if (!request.body || !("note" in request.body)) {
        return sendError(response, "invalid_parameters", "send a note, or null to clear it");
      }
      const ban = await ModerationService.updateBanNote(
        request.user.id,
        toId(request.params.serverId),
        toId(request.params.userId),
        request.body.note,
      );
      return sendSuccess<IServerBanResponse>(response, { ban });
    } catch (error) {
      if (error instanceof ModerationError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };
}
