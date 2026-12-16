import {
  IApiResponse,
  IAuthResponse,
  IRegisterResponse,
  IUpdateEmailResponse,
  IUpdatePasswordResponse,
  IRefreshTokenResponse,
  IResetPasswordResponse,
  IBlockResetResponse,
  IInterstitialReason,
  IEmailVerifyResponse,
} from "@refract-chat/sdk";
import { appLogger } from "../../middleware/logging";

import EmailAuthService from "../../services/auth/email";
import UserService from "../../services/user";
import TokenService from "../../services/token";
import ConfigLibrary from "../../lib/config";
import { deviceFromRequest } from "../../lib/signInDevice";

import { sendSuccess, sendError } from "../../lib/responseHelper";
import { ApplicationError } from "../../lib/applicationError";

export default class EmailAuthController {
  // send a verification email unless one went out within the resend cooldown. Never throws:
  // a delivery failure is logged but must not fail the sign-in or registration that triggered it
  private static sendVerificationIfDue = async (userId: number, email: string) => {
    try {
      const availableAt = await EmailAuthService.getVerificationResendAvailableAt(userId);
      if (availableAt) {
        appLogger.debug("verification email not sent, one was sent recently", {
          userId,
          resendAvailableAt: availableAt.toISOString(),
        });
        return;
      }
      await EmailAuthService.requestEmailVerification(userId, email);
    } catch (error) {
      appLogger.error("failed to send verification email", {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  ///
  /// User Auth

  static postLogin = async (request, response, next) => {
    try {
      if (!ConfigLibrary.getAuthMethod("email")?.enabled)
        return sendError(response, "insufficient_permissions", "Email sign-in is disabled on this instance.", 403);
      const { userId, ...credentials } = await EmailAuthService.signIn(request.body.email, request.body.password, {
        persistent: request.body.persistent === true,
        device: deviceFromRequest(request),
      });
      const privateUser = await UserService.getById(userId);

      if ("interstitial" in credentials) {
        appLogger.info("sign-in held at interstitial", { userId, interstitial: credentials.interstitial });
        // the interstitial tells the user a link is in their inbox, so make sure one is
        if (credentials.interstitial === "pending-email-verification") {
          await EmailAuthController.sendVerificationIfDue(userId, request.body.email);
        }
      } else {
        appLogger.info("signing in user", { userId });
      }

      return sendSuccess<IAuthResponse>(response, { ...credentials, user: privateUser });
    } catch (error) {
      if (error instanceof ApplicationError) return sendError(response, error.code, error.message, error.status);
      return next(error);
    }
  };

  static postRegister = async (request, response, next) => {
    try {
      if (
        !ConfigLibrary.getAuthMethod("email")?.enabled ||
        ConfigLibrary.getAuthConfig().registrationPolicy !== "open"
      ) {
        return sendError(
          response,
          "insufficient_permissions",
          "Public registration is disabled on this instance. Contact your instance administrator.",
          403,
        );
      }
      const email = request.body?.email;
      const persistent = request.body?.persistent === true;
      const verificationRequired = !!(ConfigLibrary.getAuthMethod("email") as any)?.verificationRequired;

      // With verification required, an address that already has an account gets the same
      // answer as a new one, and its owner is told someone tried; either way the next step
      // is a link in that inbox. Without it the account is usable at once, so a taken
      // address can't be hidden and is refused as such.
      let user;
      try {
        user = await EmailAuthService.createEmailAuth(email, request.body?.password);
      } catch (error) {
        if (!verificationRequired || !(error instanceof ApplicationError) || error.code !== "email_taken") throw error;
        try {
          await EmailAuthService.sendSignUpAttemptNotice(email);
        } catch (noticeError) {
          appLogger.error("failed to send sign-up attempt notice", {
            error: noticeError instanceof Error ? noticeError.message : String(noticeError),
          });
        }
        return sendSuccess<IRegisterResponse>(response, { interstitial: "pending-email-verification" });
      }

      if (verificationRequired) {
        await EmailAuthController.sendVerificationIfDue(user.id, email);
        appLogger.info("register: waiting for email verification", { userId: user.id });
        return sendSuccess<IRegisterResponse>(response, { interstitial: "pending-email-verification" });
      }

      const privateUser = await UserService.getById(user.id);

      // admin approval: held with a LOGIN token until an admin decides
      if (ConfigLibrary.getAuthConfig().adminApprovalRequired) {
        const { token: loginToken } = await TokenService.issue(
          user.id,
          "LOGIN",
          undefined,
          undefined,
          persistent ? { persistent: true } : {},
        );
        appLogger.info("register: waiting for admin approval", { userId: user.id });
        return sendSuccess<IRegisterResponse>(response, {
          user: privateUser,
          loginToken,
          interstitial: "pending-approval",
        });
      }

      // no interstitial needed, issue real tokens and return them
      const { token: accessToken, refreshToken } = await TokenService.issueLogin(user.id, {
        persistent,
        device: deviceFromRequest(request),
      });

      return sendSuccess<IAuthResponse>(response, {
        user: privateUser,
        token: accessToken,
        refreshToken,
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      appLogger.error("registration failed", {
        email: request.body.email,
        error: errorMessage,
        stack: error instanceof Error ? error.stack : undefined,
      });
      next(error);
    }
  };

  static postChangePassword = async (request, response, next) => {
    try {
      const { currentPassword, newPassword } = request.body;

      if (!currentPassword || !newPassword) {
        return sendError(response, "invalid_parameters", "current and new password are required");
      }

      appLogger.debug(request.user.id);

      const outcome = await EmailAuthService.updatePassword(request.user.id, newPassword, currentPassword);
      return sendSuccess<IUpdatePasswordResponse>(response, { ...outcome, userId: request.user.id });
    } catch (error) {
      next(error);
    }
  };

  static postRefreshToken = async (request, response, next) => {
    try {
      const { refreshToken } = request.body;

      if (typeof refreshToken !== "string" || !refreshToken) {
        return sendError(response, "refresh_token_required");
      }

      // a new session, and a new refresh token that replaces this one
      const renewed = await TokenService.renewSignIn(refreshToken, request.clientIp || null);
      return sendSuccess<IRefreshTokenResponse>(response, renewed);
    } catch (error) {
      next(error);
    }
  };

  // check if user has been approved (role changed from "NEW" to "USER")
  static postCheckLoginStatus = async (request, response, next) => {
    try {
      const { loginToken } = request.body;

      if (!loginToken) {
        return sendError(response, "invalid_parameters", "login token is required");
      }

      // validate the LOGIN token to get the user ID
      const tokenRecord = await TokenService.validate(loginToken, false);
      if (!tokenRecord) {
        appLogger.warn("login status check rejected", { reason: "invalid_or_expired_token" });
        return sendError(response, "invalid_or_expired_token", undefined, 401);
      }

      if (tokenRecord.type !== "LOGIN" || !("userId" in tokenRecord)) {
        appLogger.warn("login status check rejected", { reason: "invalid_token_type", tokenType: tokenRecord.type });
        return sendError(response, "invalid_token_type", undefined, 401);
      }

      const privateUser = await UserService.getById(tokenRecord.userId);
      if (!privateUser) {
        return sendError(response, "user_not_found", undefined, 404);
      }
      if (privateUser.instanceRole === "DENIED") return sendError(response, "account_denied", undefined, 403);

      // check if email verification is required and not done (takes priority over admin approval)
      const emailAuthMethod = ConfigLibrary.getAuthMethod("email") as any;
      const emailVerificationRequired = emailAuthMethod?.verificationRequired ?? false;

      if (emailVerificationRequired && emailAuthMethod?.enabled) {
        const userAuthMethod = await EmailAuthService.findEmailAuthMethodForUserId(privateUser.id);

        if (userAuthMethod && userAuthMethod.emailVerified !== true) {
          const resendAvailableAt = await EmailAuthService.getVerificationResendAvailableAt(privateUser.id);
          appLogger.debug("login status: pending email verification", { userId: privateUser.id });
          return sendSuccess<IAuthResponse>(response, {
            user: privateUser,
            interstitial: "pending-email-verification",
            verificationResendAvailableAt: resendAvailableAt ? resendAvailableAt.toISOString() : null,
          });
        }
      }

      // check if user needs admin approval (role is "NEW")
      if (privateUser.instanceRole === "NEW") {
        appLogger.debug("login status: pending approval", { userId: privateUser.id });
        return sendSuccess<IAuthResponse>(response, {
          user: privateUser,
          interstitial: "pending-approval",
        });
      }

      // all checks passed, issue real tokens
      const { token: accessToken, refreshToken } = await TokenService.exchangeLogin(loginToken, {
        device: deviceFromRequest(request),
      });
      appLogger.info("login status: interstitial cleared, signing in user", { userId: privateUser.id });

      return sendSuccess<IAuthResponse>(response, {
        token: accessToken,
        refreshToken,
        user: privateUser,
      });
    } catch (error) {
      appLogger.debug("check login status error:", error);
      next(error);
    }
  };

  ///
  /// Password Reset

  // request that a password reset email be sent
  static postResetRequest = async (request, response, next) => {
    try {
      const { email } = request.body;
      // security middleware already normalizes and stores these values on the
      // request object. fall back to the old header-based lookups for tests and
      // any callers that haven't wired up the middleware yet.
      const ip = (request as any).clientIp;
      const ua = (request as any).userAgent;

      await EmailAuthService.requestPasswordReset(email, ip, ua);
      // always return success for security
      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };

  // perform the actual password reset using the token
  static postResetComplete = async (request, response, next) => {
    try {
      const { resetToken, newPassword } = request.body;

      if (!resetToken) {
        return sendError(response, "invalid_parameters", "reset token is required");
      }

      const outcome = await EmailAuthService.completePasswordReset(resetToken, newPassword);
      return sendSuccess<IResetPasswordResponse>(response, outcome);
    } catch (error) {
      next(error);
    }
  };

  // authenticated endpoint to block future reset emails for current user
  static postResetBlock = async (request, response, next) => {
    try {
      const { days } = request.body;
      if (typeof days !== "number" || days < 0) {
        return sendError(response, "invalid_parameters", "days must be non-negative number");
      }
      const until = await EmailAuthService.blockResets(request.user.id, days);
      return sendSuccess<IBlockResetResponse>(response, { blockedUntil: until.toISOString() });
    } catch (error) {
      next(error);
    }
  };

  ///
  /// Email Verify

  // resend verification email (authenticated endpoint for users who need to re-verify)
  static postVerifyEmailRequest = async (request, response, next) => {
    try {
      const userId = request.user.id;
      const email = request.body.email;

      if (typeof email !== "string" || !email.includes("@")) {
        return sendError(response, "invalid_parameters", "valid email is required");
      }

      const availableAt = await EmailAuthService.getVerificationResendAvailableAt(userId);
      if (availableAt) {
        const waitSeconds = Math.ceil((availableAt.getTime() - Date.now()) / 1000);
        appLogger.info("verification resend refused, cooldown active", { userId, waitSeconds });
        return sendError(
          response,
          "email_verification_cooldown",
          `You can request another verification email in ${waitSeconds} seconds.`,
          429,
        );
      }

      await EmailAuthService.requestEmailVerification(userId, email);

      const resendAvailableAt = new Date(Date.now() + ConfigLibrary.getEmailResendCooldownSeconds() * 1000);
      return sendSuccess<IEmailVerifyResponse>(response, { resendAvailableAt: resendAvailableAt.toISOString() });
    } catch (error) {
      appLogger.debug("request verify email error:", error);
      next(error);
    }
  };

  // verify email using validation token
  static postVerifyEmailComplete = async (request, response, next) => {
    try {
      const { validationToken } = request.body;

      if (!validationToken) {
        return sendError(response, "invalid_parameters", "validation token is required");
      }

      await EmailAuthService.completeEmailVerification(validationToken);

      return sendSuccess(response, {});
    } catch (error) {
      appLogger.debug("email verification error:", error);
      next(error);
    }
  };

  ///
  /// Change Email

  // one link of this kind per account per resend cooldown, whichever of verify, change or add sent it
  private static throwIfResendCoolingDown = async (userId: number) => {
    const availableAt = await EmailAuthService.getVerificationResendAvailableAt(userId);
    if (!availableAt) return;
    const waitSeconds = Math.ceil((availableAt.getTime() - Date.now()) / 1000);
    appLogger.info("email link refused, cooldown active", { userId, waitSeconds });
    throw new ApplicationError(
      "email_verification_cooldown",
      `You can request another email in ${waitSeconds} seconds.`,
      429,
    );
  };

  // request to change email: sends a link to the new address. The account keeps its address until it is used
  static postRequestEmailChange = async (request, response, next) => {
    try {
      const { email, password } = request.body ?? {};
      await EmailAuthController.throwIfResendCoolingDown(request.user.id);

      await EmailAuthService.requestEmailChange(request.user.id, email, password);

      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // complete email change using validation token
  static postCompleteEmailChange = async (request, response, next) => {
    try {
      const { validationToken } = request.body;

      if (!validationToken) {
        return sendError(response, "invalid_parameters", "validation token is required");
      }

      const outcome = await EmailAuthService.consumeEmailChange(validationToken);
      return sendSuccess<IUpdateEmailResponse>(response, outcome);
    } catch (error) {
      appLogger.debug("complete email change error:", error);
      next(error);
    }
  };

  ///
  /// Add Email (for accounts that sign in only with OAuth providers)

  // sends a link that confirms the address and creates the email sign-in with the password given here
  static postRequestEmailAdd = async (request, response, next) => {
    try {
      const { email, password } = request.body ?? {};
      await EmailAuthController.throwIfResendCoolingDown(request.user.id);

      await EmailAuthService.requestEmailAdd(request.user.id, email, password);

      const resendAvailableAt = new Date(Date.now() + ConfigLibrary.getEmailResendCooldownSeconds() * 1000);
      return sendSuccess<IEmailVerifyResponse>(response, { resendAvailableAt: resendAvailableAt.toISOString() });
    } catch (error) {
      next(error);
    }
  };

  // completes from the emailed link; the link's token is the proof, so no session is needed
  static postCompleteEmailAdd = async (request, response, next) => {
    try {
      const { validationToken } = request.body ?? {};
      if (!validationToken) {
        return sendError(response, "invalid_parameters", "validation token is required");
      }

      await EmailAuthService.consumeEmailAdd(validationToken);

      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      appLogger.debug("complete email add error:", error);
      next(error);
    }
  };
}
