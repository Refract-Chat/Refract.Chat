import { API_ERROR_MESSAGES, type ISignIn } from "@refract-chat/sdk";
import { Op } from "sequelize";

import database from "../../models";
const { UserToken } = database;

import TokenService from "./token";
import { ApplicationError } from "../lib/applicationError";
import type { ISignInDevice } from "../lib/signInDevice";

// what a sign-in recorded about its device; sign-ins from before this was recorded have none
function parseDevice(raw: string | null): Partial<ISignInDevice> & { persistent?: boolean } {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export default class SignInService {
  /**
   * The account's live sign-ins, newest first. A sign-in is live until it expires or is
   * signed out. `currentSid` marks the one making the request.
   */
  static async list(userId: number, currentSid?: string): Promise<ISignIn[]> {
    const logins = await UserToken.findAll({
      where: { userId, tokenType: "REFRESH", expiresAt: { [Op.gt]: new Date() } },
      order: [["createdAt", "DESC"]],
    });
    if (!logins.length) return [];

    // a sign-in was last used when, and from where, any session made from it or its own refresh was last used
    const sessions = await UserToken.findAll({
      where: { userId, tokenType: "SESSION", parentGuid: { [Op.in]: logins.map((login) => login.guid) } },
      attributes: ["parentGuid", "lastUsedAt", "lastIp"],
    });
    const uses = [
      ...logins.map((login) => ({ guid: login.guid, at: login.lastUsedAt, ip: login.lastIp })),
      ...sessions.map((session) => ({ guid: session.parentGuid, at: session.lastUsedAt, ip: session.lastIp })),
    ];
    const lastUsed = new Map<string, { at: Date; ip: string | null }>();
    for (const use of uses) {
      if (!use.at) continue;
      const at = new Date(use.at);
      const previous = lastUsed.get(use.guid);
      if (!previous || at > previous.at) lastUsed.set(use.guid, { at, ip: use.ip ?? null });
    }

    return logins.map((login) => {
      const device = parseDevice(login.deviceInfo);
      const used = lastUsed.get(login.guid);
      return {
        id: login.guid,
        current: login.guid === currentSid,
        clientKind: device.clientKind ?? null,
        userAgent: device.userAgent ?? null,
        ip: device.ip ?? null,
        persistent: device.persistent === true,
        createdAt: new Date(login.createdAt).toISOString(),
        lastUsedAt: (used?.at ?? new Date(login.createdAt)).toISOString(),
        lastIp: used?.ip ?? null,
        expiresAt: new Date(login.expiresAt).toISOString(),
      };
    });
  }

  /**
   * Ends one of the account's other sign-ins. The current one is refused: signing
   * out of this device is what Log out is for, and it also clears this device's app state.
   */
  static async revoke(userId: number, guid: string, currentSid?: string): Promise<void> {
    if (guid === currentSid)
      throw new ApplicationError("invalid_parameters", "To end this sign-in, use Log out instead.", 400);
    const ended = await TokenService.revokeLogin(guid, userId);
    if (!ended) throw new ApplicationError("sign_in_not_found", API_ERROR_MESSAGES.sign_in_not_found, 404);
  }

  /** Ends every sign-in except the one making the request. Returns how many were ended. */
  static async revokeOthers(userId: number, current: { sid?: string; guid: string }): Promise<number> {
    return TokenService.revokeOtherLogins(userId, { login: current.sid, session: current.guid });
  }
}
