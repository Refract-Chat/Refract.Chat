import type { IAuthMethod } from "@refract-chat/sdk";

import database from "../../../models";
const { User, UserAuthMethod } = database;

import { Transaction } from "sequelize";
import ConfigLibrary from "../../lib/config";
import { verifyPassword } from "../../lib/utils";
import { runTransaction } from "../../lib/transaction";
import { ApplicationError } from "../../lib/applicationError";

import { API_ERROR_MESSAGES } from "@refract-chat/sdk";

/** An account's sign-in method row. `methodSecret` is only present where a caller has asked for it. */
export interface AuthMethodRow {
  id: number;
  method: string;
  methodIdent: string;
  methodData?: string | null;
  emailVerified?: boolean | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** An email sign-in works once its address is verified, unless verification is off on this instance. */
function emailSignInUsable(row: AuthMethodRow): boolean {
  const email = ConfigLibrary.getAuthMethod("email");
  if (!email?.enabled) return false;
  const verificationRequired = "verificationRequired" in email && !!email.verificationRequired;
  return !verificationRequired || row.emailVerified === true;
}

/** A provider sign-in works while the instance has that provider enabled. */
function isUsable(row: AuthMethodRow): boolean {
  if (row.method === "email") return emailSignInUsable(row);
  return !!ConfigLibrary.getAuthMethod(row.method)?.enabled;
}

/** How many of these methods could sign the account in right now. */
export function usableMethodCount(rows: AuthMethodRow[]): number {
  return rows.filter(isUsable).length;
}

// what a person recognises the method by: the email address, or the provider account's email or name
function labelOf(row: AuthMethodRow): string | null {
  if (row.method === "email") return row.methodIdent;
  let data: { email?: unknown; name?: unknown } = {};
  try {
    data = row.methodData ? JSON.parse(row.methodData) : {};
  } catch {
    data = {};
  }
  if (typeof data.email === "string" && data.email) return data.email;
  if (typeof data.name === "string" && data.name) return data.name;
  return null;
}

/**
 * The account's sign-in methods as clients see them. Carries no secrets, and
 * `removable` says whether the account keeps a usable way in without that method.
 */
export function methodViews(rows: AuthMethodRow[]): IAuthMethod[] {
  const usable = usableMethodCount(rows);
  return rows.map((row) => {
    const usableWithout = usable - (isUsable(row) ? 1 : 0);
    return {
      id: row.id,
      method: row.method,
      methodIdent: row.methodIdent,
      label: labelOf(row),
      emailVerified: row.method === "email" ? row.emailVerified === true : null,
      removable: usableWithout >= 1,
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  });
}

function methodNotFound(): ApplicationError {
  return new ApplicationError("auth_method_not_found", API_ERROR_MESSAGES.auth_method_not_found, 404);
}

export default class AuthMethodService {
  /** The account's sign-in methods, for a response. */
  static async list(userId: number): Promise<IAuthMethod[]> {
    const rows = await UserAuthMethod.scope("noUser").findAll({ where: { userId }, order: [["id", "ASC"]] });
    return methodViews(rows.map((row) => row.toJSON()));
  }

  /**
   * Checks the password for changes to sign-in methods. Required when the
   * account has a password. OAuth-only accounts have none, so there is nothing to ask for.
   * Call it inside a transaction that holds the account lock.
   */
  private static async assertPassword(emailSecret: string | null | undefined, currentPassword: unknown): Promise<void> {
    if (!emailSecret) return;
    if (typeof currentPassword !== "string" || !currentPassword)
      throw new ApplicationError("invalid_parameters", "Enter your current password to change sign-in methods.", 400);
    if (!(await verifyPassword(currentPassword, emailSecret)))
      throw new ApplicationError("unauthorized", "Your current password is incorrect.", 401);
  }

  /**
   * The password check the start of an OAuth link needs, outside any transaction.
   * The link is only ever completed by the account that passed it here.
   */
  static async assertCurrentPassword(userId: number, currentPassword: unknown): Promise<void> {
    const email = await UserAuthMethod.scope("withSecret").findOne({ where: { userId, method: "email" } });
    await this.assertPassword(email?.methodSecret, currentPassword);
  }

  /**
   * Removes one of the account's sign-in methods. Its sign-ins are left alone:
   * the person removing a method is still the person using the account.
   * The account must keep a usable method. Password and last-method checks run under the account lock.
   */
  static async remove(userId: number, methodId: number, currentPassword: unknown): Promise<IAuthMethod[]> {
    return runTransaction(async (transaction) => {
      await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      const rows = await UserAuthMethod.scope("withSecret").findAll({
        where: { userId },
        order: [["id", "ASC"]],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!rows.some((row) => row.id === methodId)) throw methodNotFound();

      const email = rows.find((row) => row.method === "email");
      await this.assertPassword(email?.methodSecret, currentPassword);

      const remaining = rows.filter((row) => row.id !== methodId);
      if (usableMethodCount(remaining) < 1)
        throw new ApplicationError("last_auth_method", API_ERROR_MESSAGES.last_auth_method, 409);

      await UserAuthMethod.destroy({ where: { id: methodId, userId }, transaction });
      return methodViews(remaining.map((row) => row.toJSON()));
    });
  }

  /**
   * Links a provider identity to the account. Signs no one in. Takes the
   * account lock, so a concurrent change to the account's methods serialises with it.
   */
  static async linkOAuth(
    userId: number,
    provider: string,
    profile: { id: string; email?: string; name?: string; picture?: string },
  ): Promise<IAuthMethod[]> {
    try {
      return await runTransaction(async (transaction) => {
        await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
        const existing = await UserAuthMethod.findOne({ where: { userId, method: provider }, transaction });
        if (existing)
          throw new ApplicationError("auth_method_already_linked", API_ERROR_MESSAGES.auth_method_already_linked, 409);
        const taken = await UserAuthMethod.findOne({
          where: { method: provider, methodIdent: profile.id },
          transaction,
        });
        if (taken) throw new ApplicationError("auth_method_taken", API_ERROR_MESSAGES.auth_method_taken, 409);

        await UserAuthMethod.create(
          {
            userId,
            method: provider,
            methodIdent: profile.id,
            methodSecret: null,
            methodData: JSON.stringify({
              email: profile.email ?? null,
              name: profile.name ?? null,
              picture: profile.picture ?? null,
            }),
          },
          { transaction },
        );

        const rows = await UserAuthMethod.scope("noUser").findAll({
          where: { userId },
          order: [["id", "ASC"]],
          transaction,
        });
        return methodViews(rows.map((row) => row.toJSON()));
      });
    } catch (error: any) {
      // the database's unique keys catch a race the checks above cannot see
      if (error?.name === "SequelizeUniqueConstraintError")
        throw new ApplicationError("auth_method_taken", API_ERROR_MESSAGES.auth_method_taken, 409);
      throw error;
    }
  }

  /**
   * Adds an email sign-in method. `passwordHash` is the password the person chose
   * when they asked, held on the verification link until the link is used. The method
   * is created verified, since the link proves the address. Caller holds the account lock.
   */
  static async createEmailMethod(
    userId: number,
    emailAddress: string,
    passwordHash: string,
    transaction: Transaction,
  ): Promise<void> {
    const existing = await UserAuthMethod.findOne({ where: { userId, method: "email" }, transaction });
    if (existing)
      throw new ApplicationError("auth_method_already_linked", API_ERROR_MESSAGES.auth_method_already_linked, 409);
    const taken = await UserAuthMethod.findOne({ where: { method: "email", methodIdent: emailAddress }, transaction });
    if (taken) throw new ApplicationError("email_taken", API_ERROR_MESSAGES.email_taken, 409);
    await UserAuthMethod.create(
      { userId, method: "email", methodIdent: emailAddress, methodSecret: passwordHash, emailVerified: true },
      { transaction },
    );
  }
}
