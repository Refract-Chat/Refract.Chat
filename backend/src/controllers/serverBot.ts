import {
  API_ERROR_MESSAGES,
  IServerBotResponse,
  IServerBotsResponse,
  IServerBotTokenResponse,
  IServerBotPreviewResponse,
  IServerBotUsernameResponse,
  MediaType,
} from "@refract-chat/sdk";
import { ApplicationError } from "../lib/applicationError";
import { sendSuccess } from "../lib/responseHelper";
import ServerBotService from "../services/serverBot";
import MediaService from "../services/media";
import ServerMemberService from "../services/serverMember";
import FederationManage from "../federation/manage";
import { parseFileUpload } from "../middleware/requestLimits";

function id(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new ApplicationError("invalid_parameters", "Invalid server or bot ID", 400);
  return Number(value);
}

export default class ServerBotController {
  static list = async (request, response, next) => {
    try {
      return sendSuccess<IServerBotsResponse>(
        response,
        await ServerBotService.listWithLimits(id(request.params.serverId), request.user.id),
      );
    } catch (error) {
      next(error);
    }
  };

  static preview = async (request, response, next) => {
    try {
      return sendSuccess<IServerBotPreviewResponse>(
        response,
        await ServerBotService.preview(id(request.params.serverId), request.user.id, request.body),
      );
    } catch (error) {
      next(error);
    }
  };

  static checkUsername = async (request, response, next) => {
    try {
      const { username, botId } = request.query;
      return sendSuccess<IServerBotUsernameResponse>(
        response,
        await ServerBotService.checkUsername(
          id(request.params.serverId),
          request.user.id,
          username,
          botId === undefined ? undefined : id(botId),
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  static updateProfile = async (request, response, next) => {
    try {
      return sendSuccess<IServerBotResponse>(
        response,
        await ServerBotService.updateProfile(
          id(request.params.serverId),
          id(request.params.botId),
          request.user.id,
          request.body,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  /**
   * A bot's picture, for a server another instance owns. This request is the
   * file itself, which one instance does not hand another: it is kept here as
   * an upload of whoever sent it, like any picture they choose, and the owner
   * is asked to show it on the bot's profile, fetching the file as it does any
   * other. For a server of ours the handlers after this one take it.
   */
  static uploadAvatarElsewhere = async (request, response, next) => {
    try {
      const server = await FederationManage.copyOf(id(request.params.serverId));
      if (!server) return next();
      id(request.params.botId);
      // only one of ours who is in it has anything to send its owner, which decides the rest
      if (request.user.instanceId || !(await ServerMemberService.checkMembership(server.id, request.user.id)))
        throw new ApplicationError("insufficient_permissions", API_ERROR_MESSAGES.insufficient_permissions, 403);
      const parse = parseFileUpload(await MediaService.getUploadCap(MediaType.USER_ICON));
      await new Promise<void>((resolve, reject) =>
        parse(request, response, (error?: unknown) => (error ? reject(error) : resolve())),
      );
      const upload = await ServerBotService.storeAvatar(request.user.id, request.body, request.query.filename);
      try {
        const answer = await FederationManage.ask("bots.profile", server, {
          user: request.user,
          params: request.params,
          query: {},
          body: { icon: upload.id },
        });
        return sendSuccess(response, answer.body as any, answer.status);
      } finally {
        // passed on, it went once the owner answered; refused before that, it goes now
        await ServerBotService.discardAvatar(upload.id);
      }
    } catch (error) {
      next(error);
    }
  };

  static parseAvatarUpload = async (request, response, next) => {
    try {
      await ServerBotService.checkManage(id(request.params.serverId), id(request.params.botId), request.user.id);
      return parseFileUpload(await MediaService.getUploadCap(MediaType.USER_ICON))(request, response, next);
    } catch (error) {
      next(error);
    }
  };

  static uploadAvatar = async (request, response, next) => {
    try {
      return sendSuccess<IServerBotResponse>(
        response,
        await ServerBotService.uploadAvatar(
          id(request.params.serverId),
          id(request.params.botId),
          request.user.id,
          request.body,
          request.query.filename,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  static removeAvatar = async (request, response, next) => {
    try {
      return sendSuccess<IServerBotResponse>(
        response,
        await ServerBotService.removeAvatar(id(request.params.serverId), id(request.params.botId), request.user.id),
      );
    } catch (error) {
      next(error);
    }
  };

  static create = async (request, response, next) => {
    try {
      return sendSuccess<IServerBotTokenResponse>(
        response,
        await ServerBotService.create(id(request.params.serverId), request.user.id, request.body),
        201,
      );
    } catch (error) {
      next(error);
    }
  };

  static update = async (request, response, next) => {
    try {
      return sendSuccess<IServerBotResponse>(
        response,
        await ServerBotService.update(
          id(request.params.serverId),
          id(request.params.botId),
          request.user.id,
          request.body,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  static rotate = async (request, response, next) => {
    try {
      return sendSuccess<IServerBotTokenResponse>(
        response,
        await ServerBotService.rotate(id(request.params.serverId), id(request.params.botId), request.user.id),
      );
    } catch (error) {
      next(error);
    }
  };

  static delete = async (request, response, next) => {
    try {
      await ServerBotService.delete(id(request.params.serverId), id(request.params.botId), request.user.id);
      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };
}
