import express from "express";

import { IAuthResponse, IOAuthAuthorizeUrlResponse, IApiResponse, isHandoffToken } from "@refract-chat/sdk";

import { ensureRateLimit } from "../../../middleware/rateLimit";
import { appLogger } from "../../../middleware/logging";
import { authorizeJwt, requireUserSession } from "../../../middleware/authorize";
import { sendError, sendSuccess } from "../../../lib/responseHelper";
import { deviceFromRequest } from "../../../lib/signInDevice";

import redisStorage from "../../../redis/redis";
import OAuthStateStore from "../../../redis/oauthState";
import LoginHandoffStore, { LinkHandoffStore } from "../../../redis/loginHandoff";

import OAuthService from "../../../services/auth/oauth";
import OAuthLinkController, { MAX_OAUTH_CODE_LENGTH } from "../../../controllers/auth/oauthLink";

export const oauthRouter = express.Router();

// OAuth state store for CSRF protection
const oauthStateStore = new OAuthStateStore(redisStorage);
const loginHandoffStore = new LoginHandoffStore(redisStorage);
const linkHandoffStore = new LinkHandoffStore(redisStorage);

/**
 * GET /auth/:provider/login
 * Get OAuth authorization URL for a provider
 * Query params:
 *   - handoff_challenge (optional): SHA-256 of a client's secret verifier, for login handoff
 * Returns: { authUrl: string }
 */
oauthRouter.get("/:provider/login", ensureRateLimit({ type: "auth" }), async (req, res) => {
  const { provider } = req.params;
  const handoffChallenge = req.query.handoff_challenge;

  if (!provider || typeof provider !== "string") {
    return sendError(res, "invalid_parameters", "Missing or invalid provider", 400);
  }

  if (handoffChallenge !== undefined && !isHandoffToken(handoffChallenge)) {
    return sendError(res, "invalid_parameters", "Invalid handoff challenge", 400);
  }

  try {
    // Validate provider is configured and enabled
    OAuthService.getProviderConfig(provider);

    // Generate and store state token for CSRF protection
    const state = await oauthStateStore.generateState(provider, {
      handoffChallenge: handoffChallenge as string | undefined,
    });

    // Get authorization URL from service
    const authUrl = OAuthService.getAuthorizationUrl(provider, state);

    // Return auth URL as JSON (frontend handles redirect)
    return sendSuccess<IOAuthAuthorizeUrlResponse>(res, { authUrl });
  } catch (error) {
    appLogger.warn(`OAuth login error for provider '${provider}':`, error);
    return sendError(res, "not_found", `OAuth provider not found: ${provider}`, 404);
  }
});

/**
 * GET /auth/:provider/callback
 * Handles callback from OAuth provider with authorization code
 * Query params:
 *   - code: OAuth authorization code from provider
 *   - state: CSRF protection state token
 *   - persistent (optional): "true" for a sign-in that lasts until it is signed out
 */
oauthRouter.get("/:provider/callback", async (req, res, next) => {
  const { provider } = req.params;
  const { code, state, error, error_description } = req.query;

  try {
    // Check for OAuth error from provider
    if (error) {
      appLogger.warn(`OAuth provider ${provider} returned error: ${error} - ${error_description}`);
      return sendError(res, "unauthorized", `OAuth error: ${error}`, 401);
    }

    // Validate code and state are present
    if (!code || typeof code !== "string") {
      appLogger.warn(`OAuth callback missing authorization code for ${provider}`);
      return sendError(res, "invalid_parameters", "Missing authorization code", 400);
    }

    if (!state || typeof state !== "string") {
      appLogger.warn(`OAuth callback missing state parameter for ${provider}`);
      return sendError(res, "invalid_parameters", "Missing state parameter", 400);
    }

    // Validate and consume state token
    let stored;
    try {
      stored = await oauthStateStore.consume(state, provider);
    } catch (stateError: any) {
      appLogger.warn(`OAuth state validation failed for ${provider}:`, stateError.message);
      return sendError(res, "unauthorized", stateError.message, 401);
    }

    // a handoff sign-in must not hand its tokens to the browser that followed the redirect
    if (stored.handoffChallenge) {
      return sendError(res, "invalid_parameters", "Handoff sign-ins complete at the handoff endpoint", 400);
    }

    // a link adds a provider to a signed-in account and signs no one in
    if (stored.linkUserId) {
      return sendError(res, "invalid_parameters", "Linking completes from your account settings", 400);
    }

    // Exchange code for tokens and read the profile
    const profile = await OAuthService.resolveProfile(provider, code);

    // Handle callback: look up or create user
    const response = await OAuthService.handleCallback(provider, profile, {
      device: deviceFromRequest(req),
      persistent: req.query.persistent === "true",
    });

    // Return success response
    return sendSuccess<IAuthResponse>(res, response);
  } catch (error: any) {
    appLogger.error(`OAuth callback error for ${provider}:`, error);
    next(error);
  }
});

/**
 * POST /auth/:provider/handoff/complete
 * Run by the browser after the provider redirects, for a sign-in started with a handoff challenge.
 * Stores the outcome for the waiting client to collect; no tokens are returned here.
 * Body: { state, code } on success, or { state, error } when the provider refused
 */
oauthRouter.post("/:provider/handoff/complete", ensureRateLimit({ type: "authStatus" }), async (req, res, next) => {
  const { provider } = req.params;
  const { state, code, error } = req.body ?? {};

  if (!provider || typeof provider !== "string") {
    return sendError(res, "invalid_parameters", "Missing or invalid provider", 400);
  }

  if (typeof state !== "string" || !state) {
    return sendError(res, "invalid_parameters", "Missing state parameter", 400);
  }

  if (error !== undefined && (typeof error !== "string" || !error)) {
    return sendError(res, "invalid_parameters", "Invalid error parameter", 400);
  }

  if (error === undefined && (typeof code !== "string" || !code || code.length > MAX_OAUTH_CODE_LENGTH)) {
    return sendError(res, "invalid_parameters", "Missing authorization code", 400);
  }

  let stored;
  try {
    stored = await oauthStateStore.consume(state, provider);
  } catch (stateError: any) {
    appLogger.warn(`OAuth handoff state validation failed for ${provider}:`, stateError.message);
    return sendError(res, "unauthorized", stateError.message, 401);
  }

  if (!stored.handoffChallenge) {
    return sendError(res, "invalid_parameters", "Not a handoff sign-in", 400);
  }

  try {
    // a desktop link is collected by the signed-in app that started it, from its own namespace
    if (stored.linkUserId) {
      if (error !== undefined) {
        appLogger.warn(`OAuth provider ${provider} returned error for handoff link: ${error}`);
        await linkHandoffStore.put(stored.handoffChallenge, { kind: "error", message: `OAuth error: ${error}` });
      } else {
        const profile = await OAuthService.resolveProfile(provider, code as string);
        await linkHandoffStore.put(stored.handoffChallenge, {
          kind: "link",
          userId: stored.linkUserId,
          provider,
          profile,
        });
      }
      return sendSuccess<IApiResponse>(res, {});
    }

    if (error !== undefined) {
      appLogger.warn(`OAuth provider ${provider} returned error for handoff: ${error}`);
      await loginHandoffStore.put(stored.handoffChallenge, { kind: "error", message: `OAuth error: ${error}` });
    } else {
      const profile = await OAuthService.resolveProfile(provider, code as string);
      await loginHandoffStore.put(stored.handoffChallenge, { kind: "oauth", provider, profile });
    }
    return sendSuccess<IApiResponse>(res, {});
  } catch (err: any) {
    appLogger.error(`OAuth handoff completion error for ${provider}:`, err);
    next(err);
  }
});

/**
 * Linking a provider to the signed-in account (see OAuthLinkController).
 * The start needs the current password when the account has one; the completions need the account's session.
 */
oauthRouter.post(
  "/:provider/link",
  authorizeJwt(),
  requireUserSession(),
  ensureRateLimit({ type: "auth" }),
  OAuthLinkController.start,
);
oauthRouter.post(
  "/:provider/link/complete",
  authorizeJwt(),
  requireUserSession(),
  ensureRateLimit({ type: "auth" }),
  OAuthLinkController.complete,
);
oauthRouter.post(
  "/:provider/link/poll",
  authorizeJwt(),
  requireUserSession(),
  ensureRateLimit({ type: "authStatus" }),
  OAuthLinkController.poll,
);
