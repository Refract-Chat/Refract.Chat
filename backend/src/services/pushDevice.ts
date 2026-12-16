import { createHash } from "node:crypto";
import { Op, type Transaction } from "sequelize";
import { isValidPushKey, type IPushDevice, type IPushDeviceRegistration } from "@refract-chat/sdk";
import database from "../../models";

const { UserPushDevice, UserToken } = database;

export const validPushDeviceId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(value);

export function validPushRegistration(value: unknown): value is IPushDeviceRegistration {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { deviceId, platform, token, applicationId, encryptionKey, name, apnsEnvironment } = value as Record<
    string,
    unknown
  >;
  return (
    validPushDeviceId(deviceId) &&
    (platform === "android" || platform === "ios") &&
    typeof token === "string" &&
    token.length > 0 &&
    token.length <= 4096 &&
    /^[\x21-\x7e]+$/.test(token) &&
    !token.startsWith("ExponentPushToken[") &&
    !token.startsWith("ExpoPushToken[") &&
    typeof applicationId === "string" &&
    applicationId.length <= 255 &&
    /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)+$/.test(applicationId) &&
    isValidPushKey(encryptionKey) &&
    (name === undefined || name === null || (typeof name === "string" && name.trim().length <= 64)) &&
    (apnsEnvironment === undefined || apnsEnvironment === "sandbox" || apnsEnvironment === "production")
  );
}

/** One device a push can go to. Internal: the token and key never leave the server. */
export interface PushTarget {
  userId: number;
  deviceId: string;
  platform: "android" | "ios";
  applicationId: string;
  token: string;
  encryptionKey: string;
  apnsEnvironment?: "sandbox" | "production";
}

const serialize = (row: any): IPushDevice => ({
  deviceId: row.deviceId,
  platform: row.platform,
  applicationId: row.applicationId,
  name: row.name ?? null,
  enabled: !!row.enabled,
  updatedAt: new Date(row.updatedAt).toISOString(),
});

export default class PushDeviceService {
  /**
   * Register or refresh this installation for the sign-in `loginGuid`. Switched
   * off stays off for the same account; a phone that changes hands starts on.
   */
  static async register(
    userId: number,
    loginGuid: string,
    registration: IPushDeviceRegistration,
  ): Promise<IPushDevice> {
    const { platform, applicationId, token, deviceId, encryptionKey } = registration;
    const tokenHash = createHash("sha256").update(`${platform}:${applicationId}:${token}`).digest("hex");
    return database.sequelize.transaction(async (transaction) => {
      // A reinstall may retain the native token. Keep one recipient for it.
      await UserPushDevice.destroy({
        where: { tokenHash, deviceId: { [Op.ne]: deviceId } },
        transaction,
      });
      const existing = await UserPushDevice.findOne({ where: { deviceId }, transaction });
      const fields = {
        userId,
        loginGuid,
        deviceId,
        platform,
        applicationId,
        token,
        tokenHash,
        encryptionKey,
        name: registration.name?.trim() || null,
        apnsEnvironment: platform === "ios" ? (registration.apnsEnvironment ?? null) : null,
      };
      if (existing) {
        // `changed` alone would skip the save when nothing differs; the timestamp shows the phone is still in use
        existing.set({ ...fields, enabled: existing.userId === userId ? existing.enabled : true });
        existing.changed("updatedAt", true);
        await existing.save({ transaction });
        return serialize(existing);
      }
      return serialize(await UserPushDevice.create({ ...fields, enabled: true }, { transaction }));
    });
  }

  static async list(userId: number): Promise<IPushDevice[]> {
    const rows = await UserPushDevice.findAll({ where: { userId }, order: [["updatedAt", "DESC"]] });
    return rows.map(serialize);
  }

  /** null when the device is not this account's. */
  static async setEnabled(userId: number, deviceId: string, enabled: boolean): Promise<IPushDevice | null> {
    const row = await UserPushDevice.findOne({ where: { userId, deviceId } });
    if (!row) return null;
    await row.update({ enabled });
    return serialize(row);
  }

  /** The sign-in a device belongs to, to sign it out. null when the device is not this account's. */
  static async loginOf(userId: number, deviceId: string): Promise<string | null> {
    const row = await UserPushDevice.findOne({ where: { userId, deviceId }, attributes: ["loginGuid"] });
    return row?.loginGuid ?? null;
  }

  static async unregister(userId: number, deviceId: string): Promise<void> {
    await UserPushDevice.destroy({ where: { userId, deviceId } });
  }

  /** Everyone with a device switched on, but `exceptUserId`: the only people a push could reach. */
  static async ownersWithDevices(exceptUserId?: number): Promise<number[]> {
    const rows = await UserPushDevice.findAll({
      where: { enabled: true, ...(exceptUserId === undefined ? {} : { userId: { [Op.ne]: exceptUserId } }) },
      attributes: ["userId"],
    });
    return [...new Set<number>(rows.map((row) => row.userId))];
  }

  /** The devices pushes can go to now: switched on, and still signed in. Rows whose sign-in ended are removed. */
  static async targetsFor(userIds: number[], deviceId?: string): Promise<PushTarget[]> {
    if (userIds.length === 0) return [];
    const rows = await UserPushDevice.findAll({
      where: { userId: { [Op.in]: [...new Set(userIds)] }, enabled: true, ...(deviceId ? { deviceId } : {}) },
    });
    if (rows.length === 0) return [];
    const live = new Set(
      (
        await UserToken.findAll({
          where: {
            guid: { [Op.in]: [...new Set(rows.map((row) => row.loginGuid))] },
            tokenType: "REFRESH",
            expiresAt: { [Op.gt]: new Date() },
          },
          attributes: ["guid", "userId"],
        })
      ).map((login) => `${login.userId}:${login.guid}`),
    );
    const orphaned = rows.filter((row) => !live.has(`${row.userId}:${row.loginGuid}`));
    if (orphaned.length) await this.removeDevices(orphaned.map((row) => row.deviceId));
    return rows
      .filter((row) => live.has(`${row.userId}:${row.loginGuid}`))
      .map((row) => ({
        userId: row.userId,
        deviceId: row.deviceId,
        platform: row.platform,
        applicationId: row.applicationId,
        token: row.token,
        encryptionKey: row.encryptionKey,
        ...(row.apnsEnvironment ? { apnsEnvironment: row.apnsEnvironment } : {}),
      }));
  }

  /** Devices whose tokens Google or Apple say are dead. */
  static async removeDevices(deviceIds: string[]): Promise<void> {
    if (deviceIds.length) await UserPushDevice.destroy({ where: { deviceId: { [Op.in]: deviceIds } } });
  }

  /** Signing out or revoking a sign-in drops the device it was on. */
  static async removeForLogins(loginGuids: string[], transaction?: Transaction): Promise<void> {
    if (loginGuids.length) await UserPushDevice.destroy({ where: { loginGuid: { [Op.in]: loginGuids } }, transaction });
  }

  static async removeForUser(userId: number, transaction?: Transaction): Promise<void> {
    await UserPushDevice.destroy({ where: { userId }, transaction });
  }
}
