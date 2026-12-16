import {
  IApiResponse,
  ISoundboardCategoryResponse,
  ISoundboardSoundResponse,
  ISoundboardSoundsResponse,
} from "@refract-chat/sdk";

import SoundboardService from "../services/soundboard";
import { sendError, sendSuccess } from "../lib/responseHelper";

const parseId = (value: unknown): number | null => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/**
 * A server's soundboard. Membership, and `manage_soundboard` for changes, are
 * checked by the router; a sound is always looked up together with the server
 * in the path, so one server's managers cannot touch another server's sounds.
 */
export default class SoundboardController {
  static list = async (request, response, next) => {
    try {
      const board = await SoundboardService.boardForUser(Number(request.params.serverId), request.user.id);
      return sendSuccess<ISoundboardSoundsResponse>(response, board);
    } catch (error) {
      next(error);
    }
  };

  static create = async (request, response, next) => {
    try {
      const sound = await SoundboardService.create(Number(request.params.serverId), request.body, request.user.id);
      return sendSuccess<ISoundboardSoundResponse>(response, { sound }, 201);
    } catch (error) {
      next(error);
    }
  };

  /** the sound named in the path, if it is this server's; otherwise responds */
  private static async load(request, response): Promise<any | null> {
    const soundId = parseId(request.params.soundId);
    if (!soundId) {
      sendError(response, "invalid_parameters", "That isn't a sound id.");
      return null;
    }
    const sound = await SoundboardService.getForServer(Number(request.params.serverId), soundId);
    if (!sound) {
      sendError(response, "not_found", "That sound no longer exists.", 404);
      return null;
    }
    return sound;
  }

  static update = async (request, response, next) => {
    try {
      const existing = await SoundboardController.load(request, response);
      if (!existing) return;
      const sound = await SoundboardService.update(existing, request.body, request.user.id);
      return sendSuccess<ISoundboardSoundResponse>(response, { sound });
    } catch (error) {
      next(error);
    }
  };

  static remove = async (request, response, next) => {
    try {
      const existing = await SoundboardController.load(request, response);
      if (!existing) return;
      await SoundboardService.remove(existing, request.user.id);
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  static createCategory = async (request, response, next) => {
    try {
      const category = await SoundboardService.createCategory(
        Number(request.params.serverId),
        request.body,
        request.user.id,
      );
      return sendSuccess<ISoundboardCategoryResponse>(response, { category }, 201);
    } catch (error) {
      next(error);
    }
  };

  static reorderCategories = async (request, response, next) => {
    try {
      await SoundboardService.reorderCategories(Number(request.params.serverId), request.body?.order, request.user.id);
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  private static async loadCategory(request, response): Promise<any | null> {
    const categoryId = parseId(request.params.categoryId);
    if (!categoryId) {
      sendError(response, "invalid_parameters", "That isn't a category id.");
      return null;
    }
    const category = await SoundboardService.getCategoryForServer(Number(request.params.serverId), categoryId);
    if (!category) {
      sendError(response, "not_found", "That category no longer exists.", 404);
      return null;
    }
    return category;
  }

  static updateCategory = async (request, response, next) => {
    try {
      const existing = await SoundboardController.loadCategory(request, response);
      if (!existing) return;
      const category = await SoundboardService.updateCategory(existing, request.body, request.user.id);
      return sendSuccess<ISoundboardCategoryResponse>(response, { category });
    } catch (error) {
      next(error);
    }
  };

  static removeCategory = async (request, response, next) => {
    try {
      const existing = await SoundboardController.loadCategory(request, response);
      if (!existing) return;
      await SoundboardService.removeCategory(existing, request.user.id);
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };
}
