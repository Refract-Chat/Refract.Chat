import { combineChannelPermissions, serializePermissions } from "@refract-chat/sdk";
import { runTransaction } from "../lib/transaction";

type OverrideScope = { serverId: number } & ({ channelId: number } | { categoryId: number });

/** Persistence shared by channel/category overrides; callers authorize and invalidate. */
export default class RoleOverrideService {
  static async set(model: any, scope: OverrideScope, roleId: number, allow: bigint, deny: bigint, isPrivate: boolean) {
    const where = { ...scope, roleId };
    if (allow === 0n && deny === 0n && !isPrivate) {
      await model.destroy({ where });
      return null;
    }
    const masks = { allowPermissionMask: serializePermissions(allow), denyPermissionMask: serializePermissions(deny) };
    const [row, created] = await model.findOrCreate({ where, defaults: masks });
    if (!created) await row.update(masks);
    return row;
  }

  static async list(model: any, scope: { channelId: number } | { categoryId: number }) {
    const rows = await model.findAll({
      where: scope,
      attributes: ["roleId", "allowPermissionMask", "denyPermissionMask"],
      order: [["roleId", "ASC"]],
    });
    return rows.map((row: any) => ({
      roleId: row.roleId,
      allowPermissionMask: String(row.allowPermissionMask ?? "0"),
      denyPermissionMask: String(row.denyPermissionMask ?? "0"),
    }));
  }

  static async setAccessRoles(model: any, scope: OverrideScope, roleIds: number[], isPrivate = false): Promise<void> {
    const wanted = new Set(roleIds);
    // Selecting a role for a private channel grants the basic access promised
    // by the picker, including roles whose channel defaults are empty.
    const initialAllow = serializePermissions(
      isPrivate ? combineChannelPermissions("view_channel", "add_reactions") : 0n,
    );
    await runTransaction(async (transaction) => {
      const existing = await model.findAll({ where: scope, attributes: ["id", "roleId"], transaction });
      const current = new Set<number>(existing.map((row: any) => row.roleId));
      const removed = existing.filter((row: any) => !wanted.has(row.roleId)).map((row: any) => row.id);
      if (removed.length) await model.destroy({ where: { id: removed }, transaction });
      for (const roleId of wanted) {
        if (current.has(roleId)) continue;
        await model.create(
          { ...scope, roleId, allowPermissionMask: initialAllow, denyPermissionMask: "0" },
          { transaction },
        );
      }
    });
  }
}
