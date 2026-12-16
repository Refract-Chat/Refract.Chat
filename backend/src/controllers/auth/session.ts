import type { IApiResponse, IListSignInsResponse, IRevokeSignInsResponse } from "@refract-chat/sdk";

import { appLogger } from "../../middleware/logging";
import TokenService from "../../services/token";
import SignInService from "../../services/signIn";
import { sendError, sendSuccess } from "../../lib/responseHelper";

export default class SessionController {
  /**
   * Sign out: end the sign-in this refresh token belongs to, every session
   * made from it, and the push registration of the device it was on.
   *
   * A refresh token the sign-in has since replaced ends it too: the tab or
   * queued sign-out holding it may have missed a refresh. A token that is
   * unknown, expired or already revoked is already signed out, so this succeeds
   * either way, and a client retrying after a lost response gets the same answer.
   */
  static postLogout = async (request, response, next) => {
    try {
      const refreshToken = request.body?.refreshToken;
      if (typeof refreshToken !== "string" || !refreshToken) return sendError(response, "refresh_token_required");
      const payload = TokenService.refreshClaims(refreshToken);
      if (payload && (await TokenService.revokeLogin(payload.guid, payload.userId)))
        appLogger.info("signed out", { userId: payload.userId });
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // the account's sign-ins, marking the one this request is made from
  static getSignIns = async (request, response, next) => {
    try {
      const signIns = await SignInService.list(request.user.id, request.auth.sid);
      return sendSuccess<IListSignInsResponse>(response, { signIns });
    } catch (error) {
      next(error);
    }
  };

  // ends one other sign-in. Its sessions end with it; the device making this request is not affected
  static revokeSignIn = async (request, response, next) => {
    try {
      const guid = typeof request.params.id === "string" ? request.params.id : "";
      if (!guid) return sendError(response, "sign_in_not_found", undefined, 404);

      await SignInService.revoke(request.user.id, guid, request.auth.sid);
      appLogger.info("signed out a sign-in from the account", { userId: request.user.id });
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // ends every sign-in except this one. This device's sessions keep working, so it gets no revocation notice
  static revokeOtherSignIns = async (request, response, next) => {
    try {
      const revoked = await SignInService.revokeOthers(request.user.id, request.auth);
      appLogger.info("signed out other sign-ins", { userId: request.user.id, revoked });
      return sendSuccess<IRevokeSignInsResponse>(response, { revoked });
    } catch (error) {
      next(error);
    }
  };
}
