import { jwtDecode } from "jwt-decode";

import { ITokenType } from "./types/const";
import { toApiErrorResponse } from "./types/errors.js";

interface IBaseTokenPayload {
  iat?: number;
  exp?: number;

  type: ITokenType;
  guid: string;
  time: number;

  userId: number;
  /** Present on BOT tokens; the only server this identity may access. */
  serverId?: number;
  /** On SESSION tokens: the guid of the sign-in (its REFRESH token) the session belongs to. */
  sid?: string;
  /** On LOGIN tokens: the sign-in waiting on them asked to last until it is signed out. */
  persistent?: boolean;
}

export interface IResetTokenPayload extends IBaseTokenPayload {
  type: "RESET";

  email: string;
  username: string;
  ip: string;
  userAgent: string;
}

export interface IValidateEmailTokenPayload extends IBaseTokenPayload {
  type: "VALIDATION";
  emailAddress: string;
}

export type ITokenPayload = IBaseTokenPayload | IResetTokenPayload | IValidateEmailTokenPayload;

export class TokenUtils {
  static decodeTokenPayload(token: string): ITokenPayload | null {
    try {
      return jwtDecode<ITokenPayload>(token);
    } catch {
      return null;
    }
  }

  static isTokenExpired(token: string): boolean {
    const payload = this.decodeTokenPayload(token);
    if (!payload?.exp) return true;
    const now = Math.floor(Date.now() / 1000);
    return payload.exp < now + 30;
  }
}

// the instance refused the sign-in, as opposed to not being reachable
const SESSION_REJECTED_CODES = new Set<string>([
  "unauthorized",
  "invalid_token",
  "invalid_token_type",
  "invalid_refresh_token",
  "invalid_or_expired_token",
  "refresh_token_required",
  "account_denied",
  "account_pending",
  "remote_account",
]);

/**
 * Whether a failed refresh means the sign-in is over. Anything else (offline, a
 * server error, rate limiting) says nothing about it, so credentials must stay.
 */
export function isSessionRejected(error: unknown): boolean {
  return SESSION_REJECTED_CODES.has(toApiErrorResponse(error).code);
}
