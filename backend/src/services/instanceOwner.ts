import database from "../../models";
import ConfigLibrary from "../lib/config";
import { hashPassword } from "../lib/utils";
import EmailUserAuthService from "./auth/email";
import UserService from "./user";

/**
 * The instance's owner: its first account, user 1. Automated hosting sets it up with bootstrap when it
 * deploys an instance, and resets its password with resetPassword.
 */
export default class InstanceOwnerService {
  /**
   * Give user 1 this password and make sure it is a verified admin. An owner without an email sign-in (one
   * who signs in only with a provider, or whose creation stopped halfway) gets one for `email`. Returns the
   * address the owner signs in with; throws if user 1 was deleted, since a new account would not be user 1.
   */
  static async resetPassword(email: string, password: string): Promise<string> {
    if (!password) throw new Error("A password is required");
    if (!(await database.User.findByPk(1))) throw new Error("the owner account (user 1) no longer exists");
    const method = await EmailUserAuthService.findEmailAuthMethodForUserId(1);
    if (method) await EmailUserAuthService.updatePassword(1, password);
    else
      await database.UserAuthMethod.create({
        userId: 1,
        method: "email",
        methodIdent: email,
        methodSecret: await hashPassword(password),
      });
    await UserService.setInstanceRole(1, "ADMIN");
    await EmailUserAuthService.setEmailVerified(1);
    return method?.methodIdent ?? email;
  }

  /**
   * Set up a new instance: save the starting settings (CONFIG_KEYS keys), then create the owner. Run
   * again, as a retried deploy does, it finishes and updates the owner but leaves the settings alone:
   * they are saved before the owner exists, so an owner means they were saved once already, and from
   * then on they are the instance admins' to change.
   */
  static async bootstrap(
    email: string,
    password: string,
    settings: Record<string, unknown> = {},
  ): Promise<"created" | "updated"> {
    if (!password) throw new Error("A password is required");
    let owner: "created" | "updated" = "updated";
    if (!(await database.User.findByPk(1))) {
      if (Object.keys(settings).length) await ConfigLibrary.update(settings, [], { userId: null, role: "ADMIN" });
      const user = await EmailUserAuthService.createEmailAuth(email, password);
      if (user.id !== 1) throw new Error(`the owner must be user 1, but the new account is user ${user.id}`);
      owner = "created";
    }
    // also completes an owner whose creation stopped before its sign-in was saved
    await this.resetPassword(email, password);
    return owner;
  }
}
