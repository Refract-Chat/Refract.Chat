import type {
  IApiResponse,
  IPushDeviceResponse,
  IPushDevicesResponse,
  IPushDeviceTestResponse,
} from "@refract-chat/sdk";
import PushDeviceService, { validPushDeviceId, validPushRegistration } from "../services/pushDevice";
import PushService from "../services/push";
import TokenService from "../services/token";
import { sendError, sendSuccess } from "../lib/responseHelper";

export default class PushDeviceController {
  static register = async (request, response, next) => {
    try {
      // a device belongs to the sign-in it registered with, which signing out ends
      const loginGuid = request.auth?.sid;
      if (typeof loginGuid !== "string" || !loginGuid) {
        return sendError(
          response,
          "session_login_required",
          "Sign in again on this device to turn on notifications.",
          401,
        );
      }
      if (!validPushRegistration(request.body)) {
        return sendError(
          response,
          "invalid_parameters",
          "Supply a deviceId, native token, platform, applicationId and encryption key.",
        );
      }
      const device = await PushDeviceService.register(request.user.id, loginGuid, request.body);
      return sendSuccess<IPushDeviceResponse>(response, { device });
    } catch (error) {
      next(error);
    }
  };

  static list = async (request, response, next) => {
    try {
      const devices = await PushDeviceService.list(request.user.id);
      return sendSuccess<IPushDevicesResponse>(response, { devices });
    } catch (error) {
      next(error);
    }
  };

  static update = async (request, response, next) => {
    try {
      if (!validPushDeviceId(request.params.deviceId) || typeof request.body?.enabled !== "boolean") {
        return sendError(response, "invalid_parameters", "Supply a valid deviceId and enabled true or false.");
      }
      const device = await PushDeviceService.setEnabled(request.user.id, request.params.deviceId, request.body.enabled);
      if (!device) return sendError(response, "not_found", "That device is not registered to your account.", 404);
      return sendSuccess<IPushDeviceResponse>(response, { device });
    } catch (error) {
      next(error);
    }
  };

  static unregister = async (request, response, next) => {
    try {
      if (!validPushDeviceId(request.params.deviceId)) {
        return sendError(response, "invalid_parameters", "Supply a valid deviceId.");
      }
      await PushDeviceService.unregister(request.user.id, request.params.deviceId);
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  static test = async (request, response, next) => {
    try {
      if (!validPushDeviceId(request.params.deviceId)) {
        return sendError(response, "invalid_parameters", "Supply a valid deviceId.");
      }
      const result = await PushService.sendTest(request.user.id, request.params.deviceId);
      if (result === "not_found")
        return sendError(response, "not_found", "That device is not registered and switched on.", 404);
      if (result === "unconfigured")
        return sendError(
          response,
          "push_unavailable",
          "This instance is not registered with a push relay yet. Ask an administrator to set it up.",
          503,
        );
      return sendSuccess<IPushDeviceTestResponse>(response, result);
    } catch (error) {
      next(error);
    }
  };

  /** Sign out the phone's whole sign-in, as for a lost phone. */
  static signOut = async (request, response, next) => {
    try {
      if (!validPushDeviceId(request.params.deviceId)) {
        return sendError(response, "invalid_parameters", "Supply a valid deviceId.");
      }
      const loginGuid = await PushDeviceService.loginOf(request.user.id, request.params.deviceId);
      if (!loginGuid) return sendError(response, "not_found", "That device is not registered to your account.", 404);
      await TokenService.revokeLogin(loginGuid, request.user.id);
      // a sign-in that had already ended leaves its device behind; it goes either way
      await PushDeviceService.removeForLogins([loginGuid]);
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };
}
