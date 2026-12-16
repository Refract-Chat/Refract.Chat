import type { IAuthMethodsResponse } from "@refract-chat/sdk";

import { appLogger } from "../../middleware/logging";
import { sendError, sendSuccess } from "../../lib/responseHelper";
import AuthMethodService from "../../services/auth/methods";

export default class AuthMethodController {
  // removes one of the account's sign-in methods, returning what is left. Sign-ins are not ended.
  static remove = async (request, response, next) => {
    try {
      const methodId = Number(request.params.id);
      if (!Number.isSafeInteger(methodId) || methodId <= 0)
        return sendError(response, "auth_method_not_found", undefined, 404);

      const methods = await AuthMethodService.remove(request.user.id, methodId, request.body?.currentPassword);
      appLogger.info("removed a sign-in method", { userId: request.user.id, methodId });
      return sendSuccess<IAuthMethodsResponse>(response, { methods });
    } catch (error) {
      next(error);
    }
  };
}
