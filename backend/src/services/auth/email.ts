import { appLogger } from "../../middleware/logging";

import database from "../../../models";
const { User, UserAuthMethod, Server, ServerMember } = database;

import { hashPassword, verifyPassword } from "../../lib/utils";
import MailSender from "../../lib/email";

import TokenService from "../token";
import UserService from "../user";
import ServerMemberService from "../serverMember";
import SocketService from "../socket";
import ConfigLibrary from "../../lib/config";

import { BASE_DOMAIN } from "../../lib/const";
import type { ISignInDevice } from "../../lib/signInDevice";

import { API_ERROR_MESSAGES, IInterstitialReason, SocketEventType } from "@refract-chat/sdk";
import { Transaction } from "sequelize";
import { runTransaction } from "../../lib/transaction";
import { ApplicationError } from "../../lib/applicationError";
import { maskEmail } from "../../lib/emailTemplates";
import AuthMethodService from "./methods";

// an address change or addition is confirmed from another inbox, which can take longer than a reset
export const EMAIL_CHANGE_LINK_SECONDS = 30 * 60;

// the account has no email sign-in, so there is no password to check or change
const noPasswordMethod = () => new ApplicationError("no_password_method", API_ERROR_MESSAGES.no_password_method, 409);

// a recovery link whose account has since lost the email method it was issued for
const invalidLinkForAccount = () =>
  new ApplicationError("invalid_or_expired_token", "The account for this link is no longer available.", 401);

const isEmailShaped = (address: string) => {
  const parts = address.split("@");
  return parts.length === 2 && !!parts[0] && !!parts[1] && address.length <= 254 && !/\s/.test(address);
};

/** Rejects anything that is not one "@" with text on both sides. Deliverability is checked by the mail itself. */
export function assertEmailShape(address: unknown): asserts address is string {
  if (typeof address !== "string" || !isEmailShaped(address))
    throw new ApplicationError("invalid_parameters", "Enter a valid email address.", 400);
}

export default class EmailUserAuthService {
  /**
   * Recheck the credential under the same account lock used by recovery.
   * `persistent` asks for a sign-in that lasts until it is signed out, carried
   * through an interstitial's LOGIN token.
   */
  static async signIn(email: string, password: string, options: { persistent?: boolean; device?: ISignInDevice } = {}) {
    const method = await UserAuthMethod.scope("withSecret").findOne({ where: { method: "email", methodIdent: email } });
    if (!method || !(await verifyPassword(password, method.methodSecret)))
      throw new ApplicationError("unauthorized", "Your email or password is incorrect.", 401);
    return runTransaction(async (transaction) => {
      const current = await this.lockEmailMethod(method.userId, transaction);
      if (current.methodSecret !== method.methodSecret || current.methodIdent !== email)
        throw new ApplicationError("unauthorized", "Your credentials have changed. Please sign in again.", 401);
      const user = await User.findByPk(method.userId, { transaction });
      if (user.instanceRole === "DENIED")
        throw new ApplicationError("account_denied", "Your account has been denied access.", 403);
      const emailConfig = ConfigLibrary.getAuthMethod("email") as any;
      let interstitial: IInterstitialReason | undefined;
      if (emailConfig?.enabled && emailConfig?.verificationRequired && current.emailVerified !== true)
        interstitial = "pending-email-verification";
      else if (!["USER", "MOD", "ADMIN"].includes(user.instanceRole)) interstitial = "pending-approval";
      if (interstitial) {
        const { token: loginToken } = await TokenService.issue(
          user.id,
          "LOGIN",
          undefined,
          undefined,
          options.persistent ? { persistent: true } : {},
          transaction,
        );
        return { userId: user.id, loginToken, interstitial };
      }
      const { token, refreshToken } = await TokenService.issueLogin(user.id, options, transaction);
      return { userId: user.id, token, refreshToken };
    });
  }
  // attempt a login given an auth pairing
  static async loginAuthPair(email: string, password: string): Promise<any> {
    const userAuthMethod = await UserAuthMethod.scope("withSecret").findOne({
      where: { method: "email", methodIdent: email },
    });

    appLogger.debug("login attempt", { email, found: !!userAuthMethod });

    if (!userAuthMethod || !(await verifyPassword(password, userAuthMethod.methodSecret))) {
      throw new Error("Invalid email or password");
    }

    const user = await User.findByPk(userAuthMethod.userId);
    if (!user) throw new Error("User not found");

    return user.toJSON();
  }

  // find a user registration by email
  static async findAuthMethodByEmail(email: string) {
    const userAuthMethod = await UserAuthMethod.findOne({ where: { method: "email", methodIdent: email } });
    return userAuthMethod || null;
  }

  // find the user email auth method (without secret for security)
  static async findEmailAuthMethodForUserId(userId: number) {
    const userAuthMethod = await UserAuthMethod.findOne({ where: { method: "email", userId } });
    return userAuthMethod || null;
  }

  // find the user email auth method WITH secret - only use when verifying password
  static async findEmailAuthMethodForUserIdWithSecret(userId: number) {
    const userAuthMethod = await UserAuthMethod.scope("withSecret").findOne({ where: { method: "email", userId } });
    return userAuthMethod || null;
  }

  // create account with this auth method
  static async createEmailAuth(email: string, password: string) {
    if (typeof email !== "string" || !email) throw new Error("Email is required");
    if (typeof password !== "string" || !password) throw new Error("Password is required");

    // check email has at least one @ and it has valiues on both sides
    const emailParts = email.split("@");
    if (emailParts.length !== 2 || !emailParts[0] || !emailParts[1]) {
      throw new Error("Invalid email format");
    }

    // hashed first, so an address that already has an account takes as long to refuse
    const passwordHash = await hashPassword(password);

    // the username starts as the email prefix, numbered if someone already has it; a taken
    // address is refused with email_taken
    const userRecord = await UserService.createLocalUser(
      email.split("@")[0],
      { instanceRole: ConfigLibrary.getAuthConfig().adminApprovalRequired ? "NEW" : "USER" },
      { method: "email", methodIdent: email, methodSecret: passwordHash },
    );
    appLogger.debug("createdUser", userRecord.id);

    // try to add user to default server if configured
    // joinDefaultServer checks serverConfig.joinDefaultServer and serverConfig.defaultServerId
    try {
      await EmailUserAuthService.joinDefaultServer(userRecord.id);
    } catch (error) {
      appLogger.error(
        `failed to add user ${userRecord.id} to default server:`,
        error instanceof Error ? error.message : error,
      );
      // don't fail signup if server join fails
    }

    return userRecord.toJSON();
  }

  // tell the owner of an address that someone tried to sign up with it
  static async sendSignUpAttemptNotice(email: string) {
    const method = await EmailUserAuthService.findAuthMethodByEmail(email);
    const user = method ? await User.findByPk(method.userId, { attributes: ["username"] }) : null;
    if (user) await MailSender.sendSignUpAttemptNotice(method.methodIdent, user.username);
  }

  // join user to default server if configured
  static async joinDefaultServer(userId: number) {
    const serverConfig = ConfigLibrary.getServerConfig();
    if (!serverConfig || !serverConfig.joinDefaultServer) {
      return; // not enabled
    }

    if (!serverConfig.defaultServerId) {
      appLogger.warn("joinDefaultServer is enabled but defaultServerId is not set");
      return;
    }

    try {
      const server = await Server.findByPk(serverConfig.defaultServerId);
      if (!server) {
        appLogger.warn(`default server ${serverConfig.defaultServerId} not found`);
        return;
      }

      // check if user is already a member
      const existingMember = await ServerMember.findOne({
        where: { serverId: server.id, userId },
      });
      if (existingMember) {
        appLogger.debug(`user ${userId} already member of default server ${server.id}`);
        return;
      }

      // assigns the default role and clears cached permissions, as any other join does
      const member = await ServerMemberService.addMember(server.id, userId);
      appLogger.info(`user ${userId} added to default server ${server.id}`);

      // existing members' lists pick the newcomer up live; the newcomer has no socket yet
      const user = await UserService.getUserById(userId);
      await SocketService.emitToServer(server.id, SocketEventType.SERVER_MEMBER_JOINED, {
        serverId: server.id,
        member,
        user,
      });
    } catch (error) {
      appLogger.error(
        `failed to join user ${userId} to default server:`,
        error instanceof Error ? error.message : error,
      );
      throw error;
    }
  }

  static async updatePassword(userId: number, newPassword: string, currentPassword?: string) {
    if (typeof newPassword !== "string" || !newPassword) throw new Error("Password is required");

    const passwordHash = await hashPassword(newPassword);
    return runTransaction(async (transaction) => {
      const method = await this.lockEmailMethod(userId, transaction);
      if (currentPassword !== undefined && !(await verifyPassword(currentPassword, method.methodSecret)))
        throw new ApplicationError("unauthorized", "Your current password is incorrect.", 401);
      await method.update({ methodSecret: passwordHash }, { transaction });
      return TokenService.revokeSessionsForUser(userId, transaction);
    });
  }

  /**
   * Locks the account and its email method, so a sign-in, a credential change and a
   * recovery link cannot interleave. `missing` is what to report when there is no email method.
   */
  private static async lockEmailMethod(
    userId: number,
    transaction: Transaction,
    missing: () => ApplicationError = noPasswordMethod,
  ) {
    await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
    const method = await UserAuthMethod.scope("withSecret").findOne({
      where: { userId, method: "email" },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!method) throw missing();
    return method;
  }

  static async completePasswordReset(resetToken: string, newPassword: string) {
    if (typeof newPassword !== "string" || !newPassword) throw new Error("Password is required");
    // Reject unauthenticated attempts before the deliberately expensive hash.
    const claims = await TokenService.validate(resetToken, false);
    if (!claims || claims.type !== "RESET")
      throw new ApplicationError(
        "invalid_or_expired_token",
        "This link has expired or has already been used. Request a new link.",
        401,
      );
    const passwordHash = await hashPassword(newPassword);
    return TokenService.consume(resetToken, "RESET", async (payload, transaction) => {
      const method = await this.lockEmailMethod(payload.userId, transaction, invalidLinkForAccount);
      if (!("email" in payload) || payload.email !== method.methodIdent)
        throw new ApplicationError(
          "invalid_or_expired_token",
          "The email address for this link has changed. Request a new link.",
          401,
        );
      await method.update({ methodSecret: passwordHash }, { transaction });
      return TokenService.revokeSessionsForUser(payload.userId, transaction);
    });
  }

  // send password reset link (returns token for testing) - does nothing if email not found
  static async requestPasswordReset(email: string, ip?: string, ua?: string): Promise<string | null> {
    if (!email) throw new Error("Email is required");

    const authMethod = await EmailUserAuthService.findAuthMethodByEmail(email);
    if (!authMethod) {
      // don't reveal existence
      return null;
    }

    const user = await User.findByPk(authMethod.userId);
    if (!user) {
      return null;
    }

    // if auth method has a block in effect, refuse silently
    if (authMethod.resetBlockedTill && new Date(authMethod.resetBlockedTill) > new Date()) {
      appLogger.debug("password reset blocked until", authMethod.resetBlockedTill, "for auth method", authMethod.id);
      return null;
    }

    // issue a short-lived reset token with email/username/ip/ua embedded
    const payload: any = { email: authMethod.methodIdent, username: user.username };
    if (ip) payload.ip = ip;
    if (ua) payload.userAgent = ua;

    const { token } = await TokenService.issue(user.id, "RESET", undefined, undefined, payload);

    // send email
    // TODO queue emails to be sent in batches
    await MailSender.sendPasswordReset(authMethod.methodIdent, token, user.username);

    // return token so callers (tests) can inspect it
    return token;
  }

  // block password resets for given userId (days from now)
  static async blockResets(userId: number, days: number) {
    const authMethod = await EmailUserAuthService.findEmailAuthMethodForUserId(userId);
    if (!authMethod) throw new Error("Email auth method not found for user");
    const until = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    await authMethod.update({ resetBlockedTill: until });
    return until;
  }

  // when another verification email may be sent, or null if one can go now. Every
  // verification email issues a VALIDATION token, so the newest one marks the last send;
  // consuming or revoking it (verification, credential change) ends the cooldown.
  static async getVerificationResendAvailableAt(userId: number): Promise<Date | null> {
    const lastSent = await TokenService.lastIssuedAt(userId, "VALIDATION");
    if (!lastSent) return null;
    const availableAt = new Date(lastSent.getTime() + ConfigLibrary.getEmailResendCooldownSeconds() * 1000);
    return availableAt > new Date() ? availableAt : null;
  }

  // request email verification by sending a verification link
  static async requestEmailVerification(userId: number, email: string): Promise<string> {
    if (!email) throw new Error("email is required");

    const user = await User.findByPk(userId);
    if (!user) throw new Error("user not found");

    const authMethod = await EmailUserAuthService.findEmailAuthMethodForUserId(userId);
    if (!authMethod) throw noPasswordMethod();
    if (email !== authMethod.methodIdent)
      throw new ApplicationError(
        "invalid_parameters",
        "Verification must be sent to the account's current email address.",
      );

    appLogger.debug("requesting email verification", { userId });

    // issue a short-lived validation token
    const { token } = await TokenService.issue(userId, "VALIDATION", undefined, undefined, {
      purpose: "email_verification",
      emailAddress: authMethod.methodIdent,
    } as any);

    // send verification email
    await MailSender.sendEmailVerification(email, token, user.username);

    appLogger.info("sent email verification", { userId });
    return token;
  }

  // verify email using a validation token
  static async setEmailVerified(userId: number): Promise<boolean> {
    const authMethod = await EmailUserAuthService.findEmailAuthMethodForUserId(userId);
    if (!authMethod) throw new Error("email auth method not found");
    if (authMethod.method !== "email") throw new Error("auth method is not email");

    // mark email as verified
    await authMethod.update({ emailVerified: true });

    appLogger.debug("verified email for user", userId);
    return true;
  }

  static async completeEmailVerification(token: string) {
    await TokenService.consume(token, "VALIDATION", async (payload, transaction) => {
      const method = await this.lockEmailMethod(payload.userId, transaction, invalidLinkForAccount);
      if (
        (payload as any).purpose !== "email_verification" ||
        !("emailAddress" in payload) ||
        payload.emailAddress !== method.methodIdent
      )
        throw new ApplicationError(
          "invalid_token",
          "This link does not verify the account's current email address.",
          401,
        );
      await method.update({ emailVerified: true }, { transaction });
    });
  }

  // request email change by sending a verification link to the new email. The account keeps its
  // current address until that link is used (consumeEmailChange). Returns the link's token.
  static async requestEmailChange(userId: number, newEmail: string, currentPassword: string): Promise<string> {
    assertEmailShape(newEmail);
    if (typeof currentPassword !== "string" || !currentPassword)
      throw new ApplicationError("invalid_parameters", "Enter your current password to change your email.", 400);

    const user = await User.findByPk(userId);
    if (!user) throw new ApplicationError("user_not_found", API_ERROR_MESSAGES.user_not_found, 404);

    const authMethod = await EmailUserAuthService.findEmailAuthMethodForUserIdWithSecret(userId);
    if (!authMethod) throw noPasswordMethod();

    if (!(await verifyPassword(currentPassword, authMethod.methodSecret)))
      throw new ApplicationError("unauthorized", "Your current password is incorrect.", 401);

    if (authMethod.methodIdent === newEmail)
      throw new ApplicationError("invalid_parameters", "That is already your email address.", 400);
    if (await EmailUserAuthService.findAuthMethodByEmail(newEmail))
      throw new ApplicationError("email_taken", API_ERROR_MESSAGES.email_taken, 409);

    // the new address rides on the link; the account's address is only written when the link is used
    const payload = { emailAddress: newEmail, purpose: "email_change", previousEmail: authMethod.methodIdent };
    const { token } = await runTransaction(async (transaction) => {
      const current = await this.lockEmailMethod(userId, transaction, invalidLinkForAccount);
      if (current.methodSecret !== authMethod.methodSecret || current.methodIdent !== authMethod.methodIdent)
        throw new ApplicationError("unauthorized", "Your credentials have changed. Please sign in again.", 401);
      return TokenService.issue(userId, "VALIDATION", EMAIL_CHANGE_LINK_SECONDS, undefined, payload, transaction);
    });

    // send verification email to new email address
    await MailSender.sendEmailChangeVerification(newEmail, token, user.username);

    appLogger.debug("sent email change verification for user", userId);
    return token;
  }

  // changes the address to the one the link was sent to, once the link is used. Every sign-in
  // ends, and the previous address is told after the change commits (never if it rolls back).
  static async consumeEmailChange(token: string) {
    return TokenService.consume(token, "VALIDATION", async (payload, transaction) => {
      const method = await this.lockEmailMethod(payload.userId, transaction, invalidLinkForAccount);
      if (
        (payload as any).purpose !== "email_change" ||
        !("emailAddress" in payload) ||
        (payload as any).previousEmail !== method.methodIdent
      )
        throw new ApplicationError(
          "invalid_token",
          "This email-change link is no longer valid. Request a new link.",
          401,
        );
      const taken = await UserAuthMethod.findOne({
        where: { method: "email", methodIdent: payload.emailAddress },
        transaction,
      });
      if (taken && taken.userId !== payload.userId)
        throw new ApplicationError("email_taken", API_ERROR_MESSAGES.email_taken, 409);

      const previousEmail = method.methodIdent;
      const newEmail = payload.emailAddress;
      await method.update({ methodIdent: newEmail, emailVerified: true }, { transaction });
      const outcome = await TokenService.revokeSessionsForUser(payload.userId, transaction);

      const user = await User.findByPk(payload.userId, { transaction, attributes: ["username"] });
      transaction.afterCommit(async () => {
        try {
          await MailSender.sendEmailChangedNotice(previousEmail, maskEmail(newEmail), user?.username ?? "");
        } catch {
          // the change stands; a missed notice is logged, never reported as a failed change
          appLogger.error("email change notice to the previous address was not sent", { userId: payload.userId });
        }
      });
      // Keep the same object so the afterCommit callback can report pending work.
      return Object.assign(outcome, { userId: payload.userId });
    });
  }

  ///
  /// Add an email sign-in to an account that has none (one that signs in only with OAuth providers)

  // sends a link to the address. The password travels only as a hash held on the link's
  // record, never inside the emailed token, and it is not used until the link is.
  static async requestEmailAdd(userId: number, emailAddress: string, password: string): Promise<string> {
    if (!ConfigLibrary.getAuthMethod("email")?.enabled)
      throw new ApplicationError("insufficient_permissions", "Email sign-in is disabled on this instance.", 403);
    assertEmailShape(emailAddress);
    if (typeof password !== "string" || !password)
      throw new ApplicationError("invalid_parameters", "Choose a password for the email sign-in.", 400);

    const user = await User.findByPk(userId);
    if (!user) throw new ApplicationError("user_not_found", API_ERROR_MESSAGES.user_not_found, 404);

    const passwordHash = await hashPassword(password);
    const { token } = await runTransaction(async (transaction) => {
      await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      const hasEmail = await UserAuthMethod.findOne({ where: { userId, method: "email" }, transaction });
      if (hasEmail)
        throw new ApplicationError("auth_method_already_linked", API_ERROR_MESSAGES.auth_method_already_linked, 409);
      const taken = await UserAuthMethod.findOne({
        where: { method: "email", methodIdent: emailAddress },
        transaction,
      });
      if (taken) throw new ApplicationError("email_taken", API_ERROR_MESSAGES.email_taken, 409);
      const addPayload = { purpose: "email_add", emailAddress };
      return TokenService.issue(
        userId,
        "VALIDATION",
        EMAIL_CHANGE_LINK_SECONDS,
        { passwordHash },
        addPayload,
        transaction,
      );
    });

    await MailSender.sendEmailAddVerification(emailAddress, token, user.username);
    appLogger.debug("sent email add verification for user", userId);
    return token;
  }

  // completes the add: the email sign-in is created verified, with the password chosen when the link was requested
  static async consumeEmailAdd(token: string): Promise<void> {
    await TokenService.consume(token, "VALIDATION", async (payload, transaction, issued) => {
      const emailAddress = (payload as any).emailAddress;
      const passwordHash = issuedPasswordHash(issued.deviceInfo);
      if ((payload as any).purpose !== "email_add" || typeof emailAddress !== "string" || !passwordHash)
        throw new ApplicationError(
          "invalid_token",
          "This link does not add an email sign-in. Request a new link.",
          401,
        );
      await AuthMethodService.createEmailMethod(payload.userId, emailAddress, passwordHash, transaction);
    });
  }
}

// the password hash an add-email link was issued with, or null if the record does not carry one
function issuedPasswordHash(deviceInfo: string | null): string | null {
  try {
    const hash = deviceInfo ? JSON.parse(deviceInfo).passwordHash : null;
    return typeof hash === "string" && hash ? hash : null;
  } catch {
    return null;
  }
}
