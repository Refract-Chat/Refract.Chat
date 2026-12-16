import crypto from "crypto";

import { AccessToken } from "livekit-server-sdk";
import jwt from "jsonwebtoken";
import { Op, Transaction } from "sequelize";
import { runTransaction } from "../lib/transaction";
import { ApplicationError } from "../lib/applicationError";

import { JWT_SECRET, LIVEKIT_PUBLIC_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET } from "../lib/const";

import { appLogger } from "../middleware/logging";
import { generateGuid } from "../lib/utils";

import {
  API_ERROR_MESSAGES,
  CLIENT_KIND_ATTRIBUTE,
  ENTRANCE_SOUND_ATTRIBUTE,
  ClientKind,
  ITokenType,
  ITokenPayload,
  hasChannelPermission,
  entranceSoundFor,
  type IClientKind,
  type IClientPreferences,
} from "@refract-chat/sdk";
import PermissionService from "./permission";
import BotAccessService from "./botAccess";
import PushDeviceService from "./pushDevice";

import database from "../../models";
import type { ISignInDevice } from "../lib/signInDevice";
import ConfigLibrary from "../lib/config";
const { UserToken } = database;

export interface SessionRevocationOutcome {
  voiceDisconnectPending: boolean;
  warning?: string;
}

/** How long a remote user's voice parent lasts after their latest call request. */
const FEDERATED_VOICE_PARENT_TTL_MS = 12 * 60 * 60 * 1000;

/** A persistent sign-in's REFRESH token: in practice, until it is signed out, revoked or the account deleted. */
const PERSISTENT_LOGIN_SECONDS = 60 * 60 * 24 * 365 * 10;

/**
 * How long after a refresh the refresh token it replaced is still answered, with the same new one:
 * a retry that lost the answer, or tabs refreshing at once. After that it ends the sign-in.
 */
const ROTATION_GRACE_MS = 5 * 60 * 1000;

const hashOf = (token: string): string => crypto.createHash("sha256").update(token).digest("hex");

const refreshRefused = () =>
  new ApplicationError("invalid_refresh_token", API_ERROR_MESSAGES.invalid_refresh_token, 401);
const loginExpired = () =>
  new ApplicationError("invalid_or_expired_token", "Your sign-in session has expired. Please sign in again.", 401);

export default class TokenService {
  // default expirations (in seconds)
  private static defaultExpirySeconds(type: ITokenType) {
    switch (type) {
      case "SESSION":
        return 60 * 60 * 24 * 7; // 7 days
      case "BOT":
        return 60 * 60 * 24 * 90;
      case "REFRESH":
        return 60 * 60 * 24 * 30; // 30 days
      case "LOGIN":
        return 60 * 10; // 10 minutes (for retrying auth after interstitial)
      case "VALIDATION":
        return 60 * 5; // 5 minutes (for email verification and approval links)
      case "RESET":
        return 60 * 5; // 5 minutes
      default:
        return 60 * 60 * 24 * 365 * 10; // 10 years
    }
  }

  // issue a JWT, persist its SHA256 hash and return the plaintext token
  // Extra claims cannot override the token's identity or purpose.
  static async issue(
    userId: number,
    tokenType: ITokenType = "SESSION",
    expiresInSeconds?: number,
    deviceInfo?: any,
    extraPayload: Partial<ITokenPayload> = {},
    transaction?: Transaction,
  ) {
    if (!JWT_SECRET) throw new Error("JWT_SECRET is not configured");

    const identity = await database.User.findByPk(userId, { attributes: ["isBot", "instanceId"], transaction });
    // someone from another instance signs in there; nothing here ever credentials them
    if (identity?.instanceId) {
      throw new ApplicationError("remote_account", API_ERROR_MESSAGES.remote_account, 403);
    }
    if (
      (identity?.isBot && tokenType !== "BOT") ||
      (tokenType === "BOT" &&
        (!identity?.isBot || !Number.isSafeInteger(extraPayload.serverId) || extraPayload.serverId! <= 0))
    ) {
      throw new ApplicationError("invalid_token_type", "This credential type is not valid for this account.", 403);
    }

    appLogger.debug("issuing token for user", userId, "type", tokenType);

    const seconds = typeof expiresInSeconds === "number" ? expiresInSeconds : this.defaultExpirySeconds(tokenType);

    const tokenGuid = generateGuid("token");

    const payload: ITokenPayload = {
      ...extraPayload,
      type: tokenType,
      guid: tokenGuid,
      time: Date.now(),

      userId: userId,
    };

    const token = jwt.sign(payload, JWT_SECRET, { algorithm: "HS256", expiresIn: seconds });

    const tokenHash = hashOf(token);
    const expiresAt = new Date(Date.now() + seconds * 1000);

    const record = await UserToken.create(
      {
        userId,
        guid: tokenGuid,
        tokenHash,
        tokenType,
        expiresAt,
        deviceInfo: deviceInfo ? JSON.stringify(deviceInfo) : null,
        parentGuid: tokenType === "SESSION" && typeof extraPayload.sid === "string" ? extraPayload.sid : null,
      },
      { transaction },
    );

    appLogger.debug("created token record", { userId, tokenType, id: record.id });

    return { token, record: record.toJSON() };
  }

  /**
   * A sign-in: its REFRESH token, and a first SESSION that names it (`sid`), as
   * every session refreshed from it will. Signing out or revoking the REFRESH
   * token ends them all, and the push registration made with them.
   *
   * A persistent sign-in ("remember me", and the mobile app's) lasts until
   * then; any other lapses after `auth.sessionIdleDays` without a refresh. Its
   * JWT never expires on its own: the record's `expiresAt` is the limit, so a
   * token says nothing about whether it still works.
   */
  static async issueLogin(
    userId: number,
    options: { persistent?: boolean; device?: ISignInDevice } = {},
    transaction?: Transaction,
  ) {
    // what the account's sign-in list shows for this sign-in
    const deviceInfo = { ...options.device, persistent: options.persistent === true };
    const { token: refreshToken, record } = await this.issue(
      userId,
      "REFRESH",
      PERSISTENT_LOGIN_SECONDS,
      deviceInfo,
      {},
      transaction,
    );
    if (!options.persistent) {
      await UserToken.update(
        { expiresAt: new Date(Date.now() + ConfigLibrary.getSessionIdleMs()) },
        { where: { id: record.id }, transaction },
      );
    }
    const { token } = await this.issue(userId, "SESSION", undefined, undefined, { sid: record.guid }, transaction);
    return { token, refreshToken };
  }

  // when the user's most recent token of this type was issued, or null if they hold none
  static async lastIssuedAt(userId: number, tokenType: ITokenType): Promise<Date | null> {
    const record = await UserToken.findOne({
      where: { userId, tokenType },
      order: [["createdAt", "DESC"]],
      attributes: ["createdAt"],
    });
    return record ? new Date(record.createdAt) : null;
  }

  // find token record by plaintext token (hash lookup)
  static async findByToken(token: string) {
    const record = await UserToken.scope("withHash").findOne({ where: { tokenHash: hashOf(token) } });
    return record ? record.toJSON() : null;
  }

  // validate token (exists + not revoked + not expired + signature valid + hash matches)
  // this is the centralized validation method used by all authentication middleware.
  // `touch` records the use, and `ip` where it came from
  static async validate(token: string, touch = true, ip?: string | null): Promise<ITokenPayload | null> {
    if (typeof token !== "string" || !token) return null;
    if (!JWT_SECRET) {
      appLogger.error("[token validation] JWT_SECRET not configured");
      return null;
    }

    // check if token exists in database (if not, it's either invalid or revoked)
    const record = await UserToken.scope("withHash").findOne({ where: { tokenHash: hashOf(token) } });
    if (!record) {
      appLogger.error("[token validation] token not found in database (invalid or revoked)");
      return null;
    }

    // livekit tokens are validated by livekit server, not by us
    if (record.tokenType === "LIVEKIT") {
      appLogger.warn("[token validation] livekit token, failing JWT verification");
      return null;
    }

    // verify JWT signature and expiry for tokens
    let decoded: ITokenPayload;
    try {
      decoded = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }) as ITokenPayload;
    } catch (err) {
      appLogger.error("[token validation] JWT verification failed", err);
      return null;
    }
    if (decoded.userId !== record.userId || decoded.type !== record.tokenType || decoded.guid !== record.guid)
      return null;

    // check if token is expired based on database expiry
    const now = new Date();
    if (record.expiresAt && new Date(record.expiresAt) < now) {
      appLogger.error("[token validation] token expired", {
        expiresAt: record.expiresAt,
        now,
      });
      return null;
    }

    // update last used timestamp if requested
    if (touch) {
      record.lastUsedAt = now;
      if (ip !== undefined) record.lastIp = ip;
      await record.save();
    }

    appLogger.debug("[token validation] token valid", {
      userId: record.userId,
      tokenType: record.tokenType,
    });

    return decoded;
  }

  // revoke by token plaintext
  static async revokeByToken(token: string) {
    const tokenHash = hashOf(token);
    const record = await UserToken.findOne({ where: { tokenHash } });
    const deleted = await UserToken.destroy({ where: { tokenHash } });
    if (deleted && record?.tokenType === "REFRESH") await PushDeviceService.removeForLogins([record.guid]);
    if (deleted && (record?.tokenType === "SESSION" || record?.tokenType === "BOT"))
      await this.endLiveSessions(record.userId, record.guid);
    return deleted > 0;
  }

  // revoke by id
  static async revokeById(id: number) {
    const record = await UserToken.findByPk(id);
    const deleted = await UserToken.destroy({ where: { id } });
    if (deleted && record?.tokenType === "REFRESH") await PushDeviceService.removeForLogins([record.guid]);
    if (deleted && (record?.tokenType === "SESSION" || record?.tokenType === "BOT"))
      await this.endLiveSessions(record.userId, record.guid);
    return deleted > 0;
  }

  /**
   * End one sign-in: its REFRESH token, every session made from it (their
   * sockets and calls with them) and the push registration of the device it
   * was on. `userId` limits it to that account's own sign-ins. Idempotent.
   */
  static async revokeLogin(guid: string, userId?: number): Promise<boolean> {
    const login = await UserToken.findOne({
      where: { guid, tokenType: "REFRESH", ...(userId === undefined ? {} : { userId }) },
    });
    if (!login) return false;
    const sessions = await UserToken.findAll({
      where: { parentGuid: guid, tokenType: "SESSION", userId: login.userId },
      attributes: ["id", "guid"],
    });
    await UserToken.destroy({ where: { id: [login.id, ...sessions.map((session) => session.id)] } });
    await PushDeviceService.removeForLogins([guid]);
    for (const session of sessions) {
      try {
        await this.endLiveSessions(login.userId, session.guid);
      } catch {
        // the credentials are gone either way; a pending voice disconnection is retried by its own work
        appLogger.error("A signed-out session's voice disconnection is still pending", { userId: login.userId });
      }
    }
    return true;
  }

  // revoke all tokens for a user
  static async revokeAllForUser(userId: number) {
    const liveTokens = await UserToken.count({ where: { userId, tokenType: "LIVEKIT" } });
    const deleted = await UserToken.destroy({ where: { userId, tokenType: { [Op.ne]: "LIVEKIT" } } });
    await PushDeviceService.removeForUser(userId);
    await this.endLiveSessions(userId);
    return deleted > 0 || liveTokens > 0;
  }

  /**
   * Commit credential changes and their one-time token consumption together.
   * The operation also gets what was stored with the link when it was issued
   * (for example a password hash waiting to be confirmed), read before it is spent.
   */
  static async consume<T>(
    token: string,
    type: "RESET" | "VALIDATION",
    operation: (payload: ITokenPayload, transaction: Transaction, issued: { deviceInfo: string | null }) => Promise<T>,
  ): Promise<T> {
    const payload = await this.validate(token, false);
    if (!payload || payload.type !== type)
      throw new ApplicationError(
        "invalid_or_expired_token",
        "This link has expired or has already been used. Request a new link.",
        401,
      );
    const tokenHash = hashOf(token);
    return runTransaction(async (transaction) => {
      await database.User.findByPk(payload.userId, { transaction, lock: transaction.LOCK.UPDATE });
      const issued = await UserToken.findOne({
        where: { tokenHash, tokenType: type, expiresAt: { [Op.gt]: new Date() } },
        transaction,
      });
      const consumed = issued
        ? await UserToken.destroy({
            where: { tokenHash, tokenType: type, expiresAt: { [Op.gt]: new Date() } },
            transaction,
          })
        : 0;
      if (!issued || consumed !== 1)
        throw new ApplicationError(
          "invalid_or_expired_token",
          "This link has expired or has already been used. Request a new link.",
          401,
        );
      return operation(payload, transaction, { deviceInfo: issued.deviceInfo });
    });
  }

  /**
   * End every sign-in on the account except `keep`, plus any legacy session that
   * predates sign-in records. The kept sign-in keeps its sessions, so the device
   * making the request is not signed out and gets no revocation notice.
   * Returns how many sign-ins were ended.
   */
  static async revokeOtherLogins(userId: number, keep: { login?: string; session: string }): Promise<number> {
    const now = new Date();
    const logins = await UserToken.findAll({
      where: { userId, tokenType: "REFRESH", ...(keep.login ? { guid: { [Op.ne]: keep.login } } : {}) },
      attributes: ["guid", "expiresAt"],
    });
    let ended = 0;
    for (const login of logins) {
      // expired sign-ins are cleared too, but only live ones count as ended
      const wasActive = new Date(login.expiresAt) > now;
      const revoked = await this.revokeLogin(login.guid, userId);
      if (revoked && wasActive) ended += 1;
    }

    const legacy = await UserToken.findAll({
      where: { userId, tokenType: "SESSION", parentGuid: null, guid: { [Op.ne]: keep.session } },
      attributes: ["id", "guid"],
    });
    if (legacy.length) {
      await UserToken.destroy({ where: { id: legacy.map((session) => session.id) } });
      for (const session of legacy) {
        try {
          await this.endLiveSessions(userId, session.guid);
        } catch {
          appLogger.error("A legacy session's voice disconnection is still pending", { userId });
        }
      }
    }
    return ended;
  }

  /**
   * A sign-in's refresh token issued at `issuedAt`. The same inputs always sign the same token, so
   * the token a refresh handed out can be handed out again to a retry. Its far-off `exp` says
   * nothing: the sign-in's record decides when it ends.
   */
  private static signRefresh(userId: number, guid: string, issuedAt: number): string {
    if (!JWT_SECRET) throw new Error("JWT_SECRET is not configured");
    const payload: ITokenPayload = { type: "REFRESH", guid, time: issuedAt, userId, iat: Math.floor(issuedAt / 1000) };
    return jwt.sign(payload, JWT_SECRET, { algorithm: "HS256", expiresIn: PERSISTENT_LOGIN_SECONDS });
  }

  /** A refresh token's claims when this instance signed it, whether it is the sign-in's current token or one it replaced. */
  static refreshClaims(token: unknown): ITokenPayload | null {
    if (typeof token !== "string" || !token || !JWT_SECRET) return null;
    try {
      const claims = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }) as ITokenPayload;
      return claims.type === "REFRESH" && typeof claims.guid === "string" && Number.isSafeInteger(claims.userId)
        ? claims
        : null;
    } catch {
      return null;
    }
  }

  // an account that can no longer sign in gets no new session
  private static async assertCanSignIn(user: any, transaction: Transaction): Promise<void> {
    const { accountAccessError } = require("./session") as typeof import("./session");
    const methods = await database.UserAuthMethod.findAll({ where: { userId: user.id }, transaction });
    const accessError = accountAccessError(user, methods);
    if (accessError)
      throw new ApplicationError(accessError, "Your account cannot sign in. Contact your instance administrator.", 403);
  }

  /**
   * Renew a sign-in: a new session, and a new refresh token that replaces the one presented. The
   * account lock keeps it from racing credential recovery to resurrect a session.
   *
   * The token a refresh replaced gets the same new one back for ROTATION_GRACE_MS, for a retry
   * that lost the answer or tabs refreshing at once. Later, or for any older token, two copies of
   * the sign-in are in use, so it is ended: whoever holds the other copy is signed out too.
   */
  static async renewSignIn(
    refreshToken: string,
    ip: string | null = null,
  ): Promise<{ token: string; refreshToken: string }> {
    const claims = this.refreshClaims(refreshToken);
    if (!claims) throw refreshRefused();
    const presented = hashOf(refreshToken);
    const outcome = await runTransaction(async (transaction) => {
      const user = await database.User.findByPk(claims.userId, { transaction, lock: transaction.LOCK.UPDATE });
      const login = await UserToken.scope("withHash").findOne({
        where: { guid: claims.guid, tokenType: "REFRESH", userId: claims.userId, expiresAt: { [Op.gt]: new Date() } },
        transaction,
      });
      if (!user || !login) throw refreshRefused();
      await this.assertCanSignIn(user, transaction);

      const now = Date.now();
      let next: string;
      if (presented === login.tokenHash) {
        next = this.signRefresh(user.id, login.guid, now);
        login.previousTokenHash = presented;
        login.tokenHash = hashOf(next);
        login.rotatedAt = new Date(now);
      } else {
        const rotatedAt = login.rotatedAt ? new Date(login.rotatedAt).getTime() : 0;
        next = this.signRefresh(user.id, login.guid, rotatedAt);
        const retry =
          presented === login.previousTokenHash &&
          now - rotatedAt < ROTATION_GRACE_MS &&
          hashOf(next) === login.tokenHash;
        if (!retry) return { reused: true as const };
      }
      // using a sign-in keeps it alive; a persistent one already outlasts the idle window
      const idleExpiry = new Date(now + ConfigLibrary.getSessionIdleMs());
      if (login.expiresAt < idleExpiry) login.expiresAt = idleExpiry;
      login.lastUsedAt = new Date(now);
      login.lastIp = ip;
      await login.save({ transaction });
      // the new session belongs to the same sign-in, so signing out still ends it
      const { token } = await this.issue(user.id, "SESSION", undefined, undefined, { sid: login.guid }, transaction);
      return { token, refreshToken: next };
    });
    if ("reused" in outcome) {
      appLogger.warn("A replaced refresh token was used again; ending its sign-in", { userId: claims.userId, ip });
      await this.revokeLogin(claims.guid, claims.userId);
      throw refreshRefused();
    }
    return outcome;
  }

  /** A LOGIN token, once its interstitial is resolved, becomes a sign-in; it cannot race credential recovery to make one. */
  static async exchangeLogin(
    loginToken: string,
    options: { device?: ISignInDevice } = {},
  ): Promise<{ token: string; refreshToken: string }> {
    const payload = await this.validate(loginToken, false);
    if (!payload || payload.type !== "LOGIN") throw loginExpired();
    return runTransaction(async (transaction) => {
      const user = await database.User.findByPk(payload.userId, { transaction, lock: transaction.LOCK.UPDATE });
      const record = await UserToken.findOne({
        where: { guid: payload.guid, expiresAt: { [Op.gt]: new Date() } },
        transaction,
      });
      if (!user || !record) throw loginExpired();
      await this.assertCanSignIn(user, transaction);
      const login = await this.issueLogin(
        user.id,
        { persistent: payload.persistent === true, device: options.device },
        transaction,
      );
      await record.destroy({ transaction });
      return login;
    });
  }

  /** Credential changes also invalidate pending login and recovery links. */
  static async revokeSessionsForUser(userId: number, transaction?: Transaction): Promise<SessionRevocationOutcome> {
    await UserToken.destroy({
      where: { userId, tokenType: { [Op.in]: ["SESSION", "BOT", "REFRESH", "LOGIN", "RESET", "VALIDATION"] } },
      transaction,
    });
    // every sign-in is gone, so no phone may keep receiving the account's notifications
    await PushDeviceService.removeForUser(userId, transaction);
    const outcome: SessionRevocationOutcome = { voiceDisconnectPending: false };
    if (transaction) {
      const LivekitRoomService = require("./livekitRoom").default as typeof import("./livekitRoom").default;
      // A storage failure must roll back both credentials and recovery-link
      // consumption. Network/provider failures after commit are warnings.
      const finishVoiceRevocation = await LivekitRoomService.prepareUserSessionRevocation(
        userId,
        undefined,
        transaction,
      );
      transaction.afterCommit(async () => {
        const SocketService = require("./socket").default as typeof import("./socket").default;
        try {
          SocketService.disconnectUser(userId);
        } catch {
          appLogger.error("Session records were revoked but live socket disconnection needs revalidation", { userId });
        }
        try {
          outcome.voiceDisconnectPending = !(await finishVoiceRevocation());
        } catch {
          outcome.voiceDisconnectPending = true;
          appLogger.error("Stored voice-disconnection work is still pending after credential recovery", { userId });
        }
        if (outcome.voiceDisconnectPending)
          outcome.warning =
            "Your credentials were updated and sign-in sessions were revoked. Voice disconnection is pending and will be retried automatically.";
      });
    } else await this.endLiveSessions(userId);
    return outcome;
  }

  private static async endLiveSessions(userId: number, guid?: string) {
    const SocketService = require("./socket").default as typeof import("./socket").default;
    if (guid) SocketService.disconnectSession(guid);
    else SocketService.disconnectUser(userId);
    const LivekitRoomService = require("./livekitRoom").default as typeof import("./livekitRoom").default;
    if (!(await LivekitRoomService.revokeUserSessions(userId, guid)))
      throw new ApplicationError(
        "internal_server_error",
        "Session access was revoked, but voice disconnection is still pending and will be retried automatically.",
        503,
      );
  }

  /**
   * The parent a voice token hangs from for someone from another instance,
   * who has no session here: renewed on each call they join through their home
   * instance, and lapsing once it stops asking. Only ever made for copies of
   * remote users, and only accepted for them (LivekitRoomService.enforceParticipant).
   */
  static async federatedVoiceParent(userId: number): Promise<string> {
    const expiresAt = new Date(Date.now() + FEDERATED_VOICE_PARENT_TTL_MS);
    const existing = await UserToken.findOne({
      where: { userId, tokenType: "FEDERATED", expiresAt: { [Op.gt]: new Date() } },
    });
    if (existing) {
      await existing.update({ expiresAt });
      return existing.guid;
    }
    const guid = generateGuid("token");
    await UserToken.create({
      userId,
      guid,
      // nothing signs in with it, so it hashes nothing anyone holds
      tokenHash: crypto.createHash("sha256").update(crypto.randomBytes(32)).digest("hex"),
      tokenType: "FEDERATED",
      expiresAt,
    });
    return guid;
  }

  // generate livekit access token for a channel
  static async generateLivekitToken(
    userId: number,
    userGuid: string,
    channelId: number,
    channelGuid: string,
    username: string,
    sessionGuid?: string,
    client: IClientKind = ClientKind.DESKTOP,
    federatedEntranceSoundId?: number,
  ) {
    try {
      if (!LIVEKIT_PUBLIC_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
        throw new Error("livekit credentials not configured");
      }

      appLogger.log("[livekit token] generating token for:", {
        room: channelGuid,
        identity: userGuid,
        username: username,
      });

      // a session here, for someone from another instance the FEDERATED token
      // standing in for it while their home instance vouches for them, and for
      // a bot its BOT credential, so rotating or revoking that ends its voice too
      const session =
        sessionGuid &&
        (await UserToken.findOne({
          where: {
            guid: sessionGuid,
            userId,
            tokenType: { [Op.in]: ["SESSION", "FEDERATED", "BOT"] },
            expiresAt: { [Op.gt]: new Date() },
          },
        }));
      if (!session) return null;
      const identity = await database.User.findByPk(userId);
      if (!!identity?.isBot !== (session.tokenType === "BOT")) return null;
      if (session.tokenType === "BOT") {
        const channel = await database.Channel.findByPk(channelId);
        if (
          !identity ||
          identity.guid !== userGuid ||
          !channel ||
          channel.guid !== channelGuid ||
          channel.instanceId ||
          channel.type !== "SERVER_VOICE" ||
          !(await BotAccessService.active(userId, channel.serverId))
        )
          return null;
      }
      // Entry tokens carry no media access until the webhook validates their
      // persisted authorisation. This restricts replay of original entry tokens;
      // the ones LiveKit refreshes, a bot's included, are revoked when it is removed
      // (LivekitRoomService.removeParticipant, with LiveKit's token_revocation on).
      const ttlSeconds = 30;
      const tokenGuid = generateGuid("token");

      // Both clients can play entrance clips; only announce an existing sound
      // when the channel grants speaking and soundboard access.
      const userChannelPerms = await PermissionService.getUserChannelPermissions(channelId, userId, true);
      let entranceSoundId: number | null = null;
      if (
        !identity?.isBot &&
        hasChannelPermission(userChannelPerms, "speak") &&
        hasChannelPermission(userChannelPerms, "use_soundboard")
      ) {
        let preferences: Partial<IClientPreferences> = {};
        try {
          preferences =
            typeof identity.preferences === "string" ? JSON.parse(identity.preferences) : identity.preferences;
        } catch {
          /* malformed stored preferences do not prevent joining */
        }
        const channel = await database.Channel.findByPk(channelId, { attributes: ["serverId"] });
        // A remote user's choice travels with the signed token request. Their
        // shadow cannot supply preferences keyed by this instance's server IDs.
        const soundId = identity?.instanceId
          ? session.tokenType === "FEDERATED"
            ? federatedEntranceSoundId
            : null
          : channel?.serverId
            ? entranceSoundFor(preferences?.entranceSounds, channel.serverId)
            : null;
        if (
          channel?.serverId &&
          typeof soundId === "number" &&
          Number.isSafeInteger(soundId) &&
          soundId > 0 &&
          (await database.ServerSound.findOne({ where: { id: soundId, serverId: channel.serverId } }))
        )
          entranceSoundId = soundId;
      }

      const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
        ttl: ttlSeconds,
        name: username, // display name for the participant
        identity: userGuid, // identity of the user (guid)
        // These ids are this instance's. Everyone in the room reads them, people from other
        // instances too, where the same numbers are other users: clients find people by identity.
        metadata: JSON.stringify({ userId, channelId, voiceTokenGuid: tokenGuid }),
        attributes: {
          userId: userId.toString(),
          channelId: channelId.toString(),
          createTime: Date.now().toString(),
          // the app they are in the call from, for each listener's volume for it
          ...(client === ClientKind.MOBILE ? { [CLIENT_KIND_ATTRIBUTE]: ClientKind.MOBILE } : {}),
          ...(entranceSoundId !== null ? { [ENTRANCE_SOUND_ATTRIBUTE]: String(entranceSoundId) } : {}),
        }, // custom participant attributes
      });

      // determine livekit permissions based on user's channel role
      const canViewChannel = hasChannelPermission(userChannelPerms, "view_channel");
      const canConnect = hasChannelPermission(userChannelPerms, "connect");

      if (!canViewChannel || !canConnect) {
        appLogger.warn("[livekit token] user does not have permission to view channel, cannot generate token", {
          userId,
          channelId,
        });
        return null;
      }

      at.addGrant({
        roomList: false,
        roomRecord: false,

        // LK auto-creates rooms on join, so we don't need to grant roomCreate
        roomCreate: false,

        room: channelGuid,
        roomJoin: true,

        // Room administration stays on our backend, behind Refract permissions.
        roomAdmin: false,
        ingressAdmin: false,

        canSubscribe: false,
        canPublish: false,
        canPublishSources: [],
        canPublishData: false,

        canUpdateOwnMetadata: false,
        canSubscribeMetrics: false,
      });

      const participantToken = await at.toJwt();

      appLogger.info("[livekit token] token generated successfully for room:", channelId.toString());

      // save token to token table
      const tokenHash = hashOf(participantToken);
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

      const record = await UserToken.create({
        userId,
        guid: tokenGuid,
        tokenHash,
        tokenType: "LIVEKIT",
        expiresAt,
        deviceInfo: JSON.stringify({
          channelId,
          channelGuid,
          userGuid,
          username,
          sessionGuid,
        }),
      });

      appLogger.debug("[livekit token] saved to token table", { userId, channelId, id: record.id });

      return {
        token: participantToken,
        serverUrl: LIVEKIT_PUBLIC_URL,
        roomName: channelGuid,
      };
    } catch (error) {
      appLogger.warn("[livekit token] could not persist voice authorisation", { userId, channelId });
      return null;
    }
  }
}
