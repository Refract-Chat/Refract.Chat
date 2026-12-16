import {
  API_ERROR_MESSAGES,
  handoffChallenge,
  isHandoffToken,
  type IAuthMethodsResponse,
  type IHandoffPendingResponse,
  type IOAuthAuthorizeUrlResponse,
} from "@refract-chat/sdk";

import { ApplicationError } from "../../lib/applicationError";
import { sendError, sendSuccess } from "../../lib/responseHelper";
import { appLogger } from "../../middleware/logging";

import redisStorage from "../../redis/redis";
import OAuthStateStore from "../../redis/oauthState";
import { LinkHandoffStore } from "../../redis/loginHandoff";

import database from "../../../models";
const { UserAuthMethod } = database;

import OAuthService from "../../services/auth/oauth";
import AuthMethodService from "../../services/auth/methods";

// bounds on the browser's completion body, so a huge value cannot be stored or sent to the provider
export const MAX_OAUTH_CODE_LENGTH = 2048;

const oauthStateStore = new OAuthStateStore(redisStorage);
const linkHandoffStore = new LinkHandoffStore(redisStorage);

/**
 * Linking a provider to the signed-in account. The start, the completion and the
 * desktop poll all belong to one account: the state records who started the link, and
 * only that account can finish it. Nothing here signs anyone in.
 */
export default class OAuthLinkController {
  // starts a link. Needs the current password when the account has one, so a stolen session cannot add a sign-in
  static start = async (request, response, next) => {
    try {
      const provider = request.params.provider;
      const { currentPassword, handoffChallenge: challenge } = request.body ?? {};

      if (challenge !== undefined && !isHandoffToken(challenge))
        return sendError(response, "invalid_parameters", "Invalid handoff challenge", 400);

      try {
        OAuthService.getProviderConfig(provider);
      } catch {
        return sendError(response, "not_found", `OAuth provider not found: ${provider}`, 404);
      }

      await AuthMethodService.assertCurrentPassword(request.user.id, currentPassword);

      const existing = await UserAuthMethod.findOne({ where: { userId: request.user.id, method: provider } });
      if (existing)
        throw new ApplicationError("auth_method_already_linked", API_ERROR_MESSAGES.auth_method_already_linked, 409);

      const state = await oauthStateStore.generateState(provider, {
        handoffChallenge: challenge,
        linkUserId: request.user.id,
      });
      const authUrl = OAuthService.getAuthorizationUrl(provider, state);
      return sendSuccess<IOAuthAuthorizeUrlResponse>(response, { authUrl });
    } catch (error) {
      next(error);
    }
  };

  // completes a link started in this app: the callback page relayed the code and state here
  static complete = async (request, response, next) => {
    try {
      const provider = request.params.provider;
      const { state, code } = request.body ?? {};

      if (typeof state !== "string" || !state)
        return sendError(response, "invalid_parameters", "Missing state parameter", 400);
      if (typeof code !== "string" || !code || code.length > MAX_OAUTH_CODE_LENGTH)
        return sendError(response, "invalid_parameters", "Missing authorization code", 400);

      let stored;
      try {
        stored = await oauthStateStore.consume(state, provider);
      } catch {
        throw new ApplicationError(
          "invalid_parameters",
          "This sign-in link has expired or was already used. Start the link again from your account settings.",
          400,
        );
      }

      // a desktop link finishes at the handoff endpoint, never here
      if (stored.handoffChallenge)
        return sendError(response, "invalid_parameters", "Desktop links complete at the handoff endpoint", 400);
      if (stored.linkUserId !== request.user.id)
        return sendError(response, "insufficient_permissions", "This sign-in was started from another account.", 403);

      const profile = await OAuthService.resolveProfile(provider, code);
      const methods = await AuthMethodService.linkOAuth(request.user.id, provider, profile);
      appLogger.info("linked a sign-in method", { userId: request.user.id, method: provider });
      return sendSuccess<IAuthMethodsResponse>(response, { methods });
    } catch (error) {
      next(error);
    }
  };

  // the desktop app's check for a link finished in the system browser (see the login handoff)
  static poll = async (request, response, next) => {
    try {
      const provider = request.params.provider;
      const verifier = request.body?.verifier;

      if (!isHandoffToken(verifier)) return sendError(response, "invalid_parameters", "Invalid handoff verifier", 400);

      const payload = await linkHandoffStore.take(await handoffChallenge(verifier));
      if (!payload) return sendSuccess<IHandoffPendingResponse>(response, { pending: true }, 202);

      if (payload.kind === "error") return sendError(response, "invalid_parameters", payload.message, 400);
      if (payload.userId !== request.user.id || payload.provider !== provider)
        return sendError(response, "insufficient_permissions", "This sign-in was started from another account.", 403);

      const methods = await AuthMethodService.linkOAuth(request.user.id, provider, payload.profile);
      appLogger.info("linked a sign-in method", { userId: request.user.id, method: provider });
      return sendSuccess<IAuthMethodsResponse>(response, { methods });
    } catch (error) {
      next(error);
    }
  };
}
