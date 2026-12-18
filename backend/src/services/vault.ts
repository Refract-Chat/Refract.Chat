import database from "../../models";
import {
  isVaultWrite,
  verifyVaultSignature,
  type IVaultWrite,
  type IUserVault,
  type IVaultPublicKeys,
} from "@refract-chat/sdk";
import type { Transaction } from "sequelize";
import { ApplicationError } from "../lib/applicationError";
import { runTransaction } from "../lib/transaction";

const writeFields = ["version", "revision", "publicKeys", "slots", "contents", "signature"];
// JSON columns come back as text on some dialects
const fromJson = (value: any) => (typeof value === "string" ? JSON.parse(value) : value);
const keyTuple = (keys: IVaultPublicKeys) => [
  keys.version,
  keys.userGuid,
  keys.encryptionKey,
  keys.signingKey,
  keys.pqSigningKey,
  keys.signature.ed25519,
  keys.signature.mlDsa65,
];

export default class VaultService {
  static async getPublicKeys(userId: number, transaction?: Transaction): Promise<IVaultPublicKeys | null> {
    const row = await database.UserPublicKey.findByPk(userId, { transaction });
    return row
      ? {
          version: row.version,
          userGuid: row.userGuid,
          encryptionKey: row.encryptionKey,
          signingKey: row.signingKey,
          pqSigningKey: row.pqSigningKey,
          signature: fromJson(row.signature),
        }
      : null;
  }

  static async get(userId: number): Promise<IUserVault | null> {
    const vault = await database.UserVault.findByPk(userId);
    if (!vault) return null;
    const publicKeys = await this.getPublicKeys(userId);
    if (!publicKeys) throw new Error("Vault public keys missing");
    return this.serialize(vault, publicKeys);
  }

  private static serialize(vault: any, publicKeys: IVaultPublicKeys): IUserVault {
    return {
      version: vault.version,
      revision: vault.revision,
      publicKeys,
      slots: fromJson(vault.slots),
      contents: fromJson(vault.contents),
      signature: fromJson(vault.signature),
      createdAt: vault.createdAt.toISOString(),
      updatedAt: vault.updatedAt.toISOString(),
    };
  }

  static async save(userId: number, input: unknown, create: boolean): Promise<IUserVault> {
    // A downloaded vault also carries timestamps, so only a write is held to exactly its fields.
    if (!isVaultWrite(input) || Object.keys(input).some((field) => !writeFields.includes(field))) {
      throw new ApplicationError("invalid_parameters", "Invalid or unsupported vault format.");
    }
    if (!(await verifyVaultSignature(input))) {
      throw new ApplicationError("invalid_parameters", "Invalid vault signature.");
    }
    const snapshot: IVaultWrite = input;
    return runTransaction(async (transaction) => {
      // Serialize initial provisioning, updates and account deletion on the same owner row.
      const user = await database.User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user || user.instanceId || user.isBot || user.guid !== snapshot.publicKeys.userGuid) {
        throw new ApplicationError("invalid_parameters", "The vault must belong to the signed-in local user.");
      }
      let row = await database.UserVault.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (create && row)
        throw new ApplicationError("vault_conflict", "A vault already exists. Reload your vault.", 409);
      if (!create && !row) throw new ApplicationError("not_found", "Create a vault first.", 404);
      if (snapshot.revision !== (row ? row.revision + 1 : 1)) {
        throw new ApplicationError(
          "vault_conflict",
          "Your vault changed on another device. Reload before saving.",
          409,
        );
      }
      if (row) {
        const keys = await this.getPublicKeys(userId, transaction);
        // Version 1 permits rewrapping only. Rotation requires a future explicit protocol.
        if (!keys || keyTuple(keys).join() !== keyTuple(snapshot.publicKeys).join()) {
          throw new ApplicationError("invalid_parameters", "Vault identity keys cannot be replaced.");
        }
        // Verifying against the unchanged identity above prevents a session token alone overwriting a vault.
        await row.update(
          {
            revision: snapshot.revision,
            slots: snapshot.slots,
            contents: snapshot.contents,
            signature: snapshot.signature,
          },
          { transaction },
        );
      } else {
        await database.UserPublicKey.create({ userId, ...snapshot.publicKeys }, { transaction });
        row = await database.UserVault.create(
          {
            userId,
            version: snapshot.version,
            revision: snapshot.revision,
            slots: snapshot.slots,
            contents: snapshot.contents,
            signature: snapshot.signature,
          },
          { transaction },
        );
      }
      return this.serialize(row, snapshot.publicKeys);
    });
  }

  static async delete(userId: number): Promise<void> {
    return runTransaction(async (transaction) => {
      const user = await database.User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user || user.instanceId || user.isBot) {
        throw new ApplicationError("invalid_parameters", "Only local users can delete their vault.");
      }
      const vault = await database.UserVault.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!vault) throw new ApplicationError("not_found", "No vault to delete.", 404);
      await vault.destroy({ transaction });
      await database.UserPublicKey.destroy({ where: { userId }, transaction });
    });
  }
}
