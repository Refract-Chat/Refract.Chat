import VaultService from "../services/vault";
import { sendSuccess } from "../lib/responseHelper";
import type { IVaultResponse, IVaultPublicKeysResponse } from "@refract-chat/sdk";

export default class VaultController {
  static get = async (req, res, next) => {
    try {
      return sendSuccess<IVaultResponse>(res, { vault: await VaultService.get(req.user.id) });
    } catch (error) {
      next(error);
    }
  };

  static create = async (req, res, next) => {
    try {
      return sendSuccess<IVaultResponse>(res, { vault: await VaultService.save(req.user.id, req.body, true) }, 201);
    } catch (error) {
      next(error);
    }
  };

  static update = async (req, res, next) => {
    try {
      return sendSuccess<IVaultResponse>(res, { vault: await VaultService.save(req.user.id, req.body, false) });
    } catch (error) {
      next(error);
    }
  };

  static publicKeys = async (req, res, next) => {
    try {
      // resolved from the GUID in the path by resolveUserGuid
      const userId = Number(req.params.userId);
      return sendSuccess<IVaultPublicKeysResponse>(res, { publicKeys: await VaultService.getPublicKeys(userId) });
    } catch (error) {
      next(error);
    }
  };

  static delete = async (req, res, next) => {
    try {
      await VaultService.delete(req.user.id);
      return sendSuccess(res, {});
    } catch (error) {
      next(error);
    }
  };
}
