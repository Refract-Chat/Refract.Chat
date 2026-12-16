import NotificationSettingService, { NotificationSettingError } from "../services/notificationSetting";
import SocketService from "../services/socket";

import { sendSuccess, sendError } from "../lib/responseHelper";
import {
  IChannelNotificationSettingResponse,
  INotificationSettingsResponse,
  IServerNotificationSettingResponse,
  SocketEventType,
} from "@refract-chat/sdk";

/** route params arrive as strings; anything but a whole number becomes NaN and fails validation */
const toId = (value: unknown) => (typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN);

export default class NotificationSettingController {
  /** every server and channel notification setting the current user has changed */
  static list = async (request, response, next) => {
    try {
      const settings = await NotificationSettingService.listForUser(request.user.id);
      return sendSuccess<INotificationSettingsResponse>(response, settings);
    } catch (error) {
      next(error);
    }
  };

  static updateServer = async (request, response, next) => {
    try {
      const { muted, muteDurationSeconds, level, suppressEveryone, suppressRoles } = request.body ?? {};
      const setting = await NotificationSettingService.updateServer(request.user.id, toId(request.params.serverId), {
        muted,
        muteDurationSeconds,
        level,
        suppressEveryone,
        suppressRoles,
      });

      // the user's other devices need to agree about this
      await SocketService.emitToUser(request.user.id, SocketEventType.NOTIFICATION_SETTING_UPDATED, {
        server: setting,
      });
      return sendSuccess<IServerNotificationSettingResponse>(response, { setting });
    } catch (error) {
      if (error instanceof NotificationSettingError) {
        return sendError(response, error.code, error.message, error.status);
      }
      next(error);
    }
  };

  static updateChannel = async (request, response, next) => {
    try {
      const { muted, muteDurationSeconds, level } = request.body ?? {};
      const setting = await NotificationSettingService.updateChannel(request.user.id, toId(request.params.channelId), {
        muted,
        muteDurationSeconds,
        level,
      });

      await SocketService.emitToUser(request.user.id, SocketEventType.NOTIFICATION_SETTING_UPDATED, {
        channel: setting,
      });
      return sendSuccess<IChannelNotificationSettingResponse>(response, { setting });
    } catch (error) {
      if (error instanceof NotificationSettingError) {
        return sendError(response, error.code, error.message, error.status);
      }
      next(error);
    }
  };
}
