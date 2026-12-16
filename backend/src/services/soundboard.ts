import {
  buildCustomEmojiKey,
  INSTANCE_WIDE_EMOJI_SCOPE,
  ISoundboardCategory,
  ISoundboardSound,
  ISoundboardSoundInput,
  MAX_SOUNDBOARD_NAME_LENGTH,
  MAX_SOUNDBOARD_CATEGORY_NAME_LENGTH,
  MAX_SOUNDBOARD_CATEGORIES,
  MediaType,
  parseCustomEmojiKey,
  SocketEventType,
} from "@refract-chat/sdk";

import database from "../../models";
import ConfigLibrary from "../lib/config";
import { ApplicationError } from "../lib/applicationError";
import { getMediaApiUrl } from "../lib/media";
import { cleanProfileText } from "../lib/profileText";
import { cleanLabelEmoji } from "../lib/emoji";
import { generateGuid } from "../lib/utils";
import { MEDIA_ATTRIBUTES, USER_PUBLIC_ATTRIBUTES } from "../lib/userAttributes";
import { withLock } from "../redis/locks";
import AuditLogService from "./auditLog";
import CustomEmojiService from "./customEmoji";
import MediaService from "./media";
import SocketService from "./socket";
import UserService from "./user";
import FederationSoundboard from "../federation/soundboard";
import FederationEvents from "../federation/events";

const { ServerSound, ServerSoundCategory, Media, User, Server } = database;

const invalid = (message: string) => new ApplicationError("invalid_parameters", message);

const soundIncludes = [
  { model: Media, as: "mediaObject", attributes: MEDIA_ATTRIBUTES },
  { model: User, as: "creator", attributes: USER_PUBLIC_ATTRIBUTES },
];

/**
 * A server's soundboard sounds.
 *
 * Every member may list them; changing them needs `manage_soundboard`, which
 * the router checks. Playing a sound happens entirely client side - the
 * client downloads the clip and publishes it on its own LiveKit track - so the
 * server's part in playback is only the voice grant (see LivekitRoomService).
 */
export default class SoundboardService {
  static transform(sound: any): ISoundboardSound {
    const plain = sound.toJSON ? sound.toJSON() : sound;
    return {
      id: plain.id,
      guid: plain.guid,
      serverId: plain.serverId,
      categoryId: plain.categoryId ?? null,
      name: plain.name,
      emoji: plain.emoji ?? null,
      volume: plain.volume,
      durationMs: plain.durationMs,
      url: plain.mediaObject ? getMediaApiUrl(plain.mediaObject) : "",
      createdBy: plain.creator ? UserService.transformToMinimal(plain.creator) : null,
      createdAt: plain.createdAt,
    };
  }

  static async list(serverId: number): Promise<ISoundboardSound[]> {
    const server = serverId ? await Server.findByPk(serverId, { attributes: ["guid"] }) : null;
    const sounds = await ServerSound.findAll({
      where: { serverId },
      include: soundIncludes,
      order: [["name", "ASC"]],
    });
    return sounds.map((sound) => ({ ...this.transform(sound), ...(server ? { serverGuid: server.guid } : {}) }));
  }

  static async listForUser(serverId: number, userId: number): Promise<ISoundboardSound[]> {
    const server = await Server.findByPk(serverId);
    return server?.instanceId ? FederationSoundboard.list(server, userId) : this.list(serverId);
  }

  static transformCategory(category: any): ISoundboardCategory {
    return { id: category.id, guid: category.guid, serverId: category.serverId, name: category.name };
  }

  static async listCategories(serverId: number): Promise<ISoundboardCategory[]> {
    const categories = await ServerSoundCategory.findAll({
      where: { serverId },
      order: [
        ["position", "ASC"],
        ["name", "ASC"],
      ],
    });
    return categories.map((category) => this.transformCategory(category));
  }

  /** the categories in order, and where Uncategorized sits among them (omitted: last) */
  static async layout(
    serverId: number,
  ): Promise<{ categories: ISoundboardCategory[]; uncategorizedPosition?: number }> {
    const [categories, server] = await Promise.all([
      this.listCategories(serverId),
      Server.findByPk(serverId, { attributes: ["soundboardUncategorizedPosition"] }),
    ]);
    const position = server?.soundboardUncategorizedPosition;
    return { categories, ...(position === null || position === undefined ? {} : { uncategorizedPosition: position }) };
  }

  static async boardForUser(serverId: number, userId: number) {
    const server = await Server.findByPk(serverId);
    if (server?.instanceId) return FederationSoundboard.board(server, userId);
    const [sounds, layout] = await Promise.all([this.list(serverId), this.layout(serverId)]);
    return { sounds, ...layout };
  }

  static async getCategoryForServer(serverId: number, categoryId: number) {
    return ServerSoundCategory.findOne({ where: { id: categoryId, serverId } });
  }

  /** All category changes and sound assignments take this same server lock. */
  private static async lockServer(serverId: number, transaction: any) {
    if (serverId !== 0 && !(await Server.findByPk(serverId, { transaction, lock: transaction.LOCK.UPDATE })))
      throw new ApplicationError("server_not_found", "That server no longer exists.", 404);
  }

  private static async categoryName(input: { name?: unknown }, serverId: number, existing: any, transaction: any) {
    const name = cleanProfileText(input?.name ?? null, "Category name", MAX_SOUNDBOARD_CATEGORY_NAME_LENGTH);
    if (!name) throw invalid("Give the category a name.");
    const categories = await ServerSoundCategory.findAll({ where: { serverId }, transaction });
    if (
      categories.some((category) => category.id !== existing?.id && category.name.toLowerCase() === name.toLowerCase())
    )
      throw invalid(`There is already a category called "${name}" here.`);
    return name;
  }

  static async createCategory(
    serverId: number,
    input: { name?: unknown },
    actorId: number,
  ): Promise<ISoundboardCategory> {
    const category = await database.sequelize.transaction(async (transaction: any) => {
      await this.lockServer(serverId, transaction);
      if ((await ServerSoundCategory.count({ where: { serverId }, transaction })) >= MAX_SOUNDBOARD_CATEGORIES)
        throw invalid(`A server can have at most ${MAX_SOUNDBOARD_CATEGORIES} sound categories.`);
      const name = await this.categoryName(input, serverId, null, transaction);
      const last = await ServerSoundCategory.max("position", { where: { serverId }, transaction });
      const position = typeof last === "number" ? last + 1 : 0;
      return ServerSoundCategory.create(
        { guid: generateGuid("soundcategory"), serverId, name, position },
        { transaction },
      );
    });
    await AuditLogService.record(
      serverId,
      actorId,
      "soundboard_create",
      {
        type: "category",
        id: category.id,
        name: category.name,
      },
      { kind: "soundboard_category" },
    );
    await this.announce(serverId);
    return this.transformCategory(category);
  }

  static async updateCategory(category: any, input: { name?: unknown }, actorId: number): Promise<ISoundboardCategory> {
    const serverId = category.serverId;
    await database.sequelize.transaction(async (transaction: any) => {
      await this.lockServer(serverId, transaction);
      category = await ServerSoundCategory.findOne({
        where: { id: category.id, serverId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!category) throw new ApplicationError("not_found", "That category no longer exists.", 404);
      await category.update({ name: await this.categoryName(input, serverId, category, transaction) }, { transaction });
    });
    await AuditLogService.record(
      serverId,
      actorId,
      "soundboard_update",
      {
        type: "category",
        id: category.id,
        name: category.name,
      },
      { kind: "soundboard_category", changed: ["name"] },
    );
    await this.announce(serverId);
    return this.transformCategory(category);
  }

  /**
   * Put the categories in a new order. `order` holds every category id once,
   * and one null where Uncategorized goes.
   */
  static async reorderCategories(serverId: number, order: unknown, actorId: number): Promise<void> {
    if (!Array.isArray(order) || order.filter((id) => id === null).length !== 1)
      throw invalid("Send the categories in their new order, with one place for Uncategorized.");
    await database.sequelize.transaction(async (transaction: any) => {
      await this.lockServer(serverId, transaction);
      const categories = await ServerSoundCategory.findAll({ where: { serverId }, transaction });
      const ids = new Set(categories.map((category) => category.id));
      const listed = order.filter((id) => id !== null);
      if (listed.length !== ids.size || new Set(listed).size !== ids.size || !listed.every((id) => ids.has(id)))
        throw invalid("The categories have changed; reload the soundboard and try again.");
      for (const category of categories) {
        const position = order.indexOf(category.id);
        if (category.position !== position) await category.update({ position }, { transaction });
      }
      await Server.update(
        { soundboardUncategorizedPosition: order.indexOf(null) },
        { where: { id: serverId }, transaction },
      );
    });
    await AuditLogService.record(serverId, actorId, "soundboard_update", null, {
      kind: "soundboard_category",
      changed: ["position"],
    });
    await this.announce(serverId);
  }

  static async removeCategory(category: any, actorId: number): Promise<void> {
    await database.sequelize.transaction(async (transaction: any) => {
      await this.lockServer(category.serverId, transaction);
      await ServerSound.update(
        { categoryId: null },
        { where: { serverId: category.serverId, categoryId: category.id }, transaction },
      );
      await ServerSoundCategory.destroy({ where: { serverId: category.serverId, id: category.id }, transaction });
    });
    await AuditLogService.record(
      category.serverId,
      actorId,
      "soundboard_delete",
      {
        type: "category",
        id: category.id,
        name: category.name,
      },
      { kind: "soundboard_category" },
    );
    await this.announce(category.serverId);
  }

  private static async checkCategory(values: Record<string, unknown>, serverId: number, transaction: any) {
    if (
      values.categoryId !== undefined &&
      values.categoryId !== null &&
      !(await ServerSoundCategory.findOne({ where: { id: values.categoryId, serverId }, transaction }))
    )
      throw invalid("Choose a sound category from this server.");
  }

  /** the sound, only if it belongs to this server */
  static async getForServer(serverId: number, soundId: number) {
    return ServerSound.findOne({ where: { id: soundId, serverId } });
  }

  /** check a create or update, returning the columns to write */
  private static async validate(
    input: ISoundboardSoundInput,
    serverId: number,
    existing: any | null,
  ): Promise<Record<string, unknown>> {
    if (!input || typeof input !== "object") throw invalid("Send the sound's details.");
    const values: Record<string, unknown> = {};

    if (input.categoryId !== undefined) {
      if (
        input.categoryId !== null &&
        (typeof input.categoryId !== "number" || !Number.isSafeInteger(input.categoryId) || input.categoryId <= 0)
      )
        throw invalid("Choose a valid sound category, or leave the sound uncategorized.");
      values.categoryId = input.categoryId;
    }

    if (input.name !== undefined || !existing) {
      const name = cleanProfileText(input.name ?? null, "Sound name", MAX_SOUNDBOARD_NAME_LENGTH);
      if (!name) throw invalid("Give the sound a name.");
      const taken = await ServerSound.findAll({ where: { serverId }, attributes: ["id", "name"] });
      if (taken.some((sound) => sound.id !== existing?.id && sound.name.toLowerCase() === name.toLowerCase())) {
        throw invalid(`There is already a sound called "${name}" here.`);
      }
      values.name = name;
    }
    if (input.emoji !== undefined) {
      const customEmojiId = typeof input.emoji === "string" ? parseCustomEmojiKey(input.emoji.trim()) : null;
      if (customEmojiId !== null) {
        const emoji = await CustomEmojiService.getById(customEmojiId);
        if (!emoji || emoji.serverId !== INSTANCE_WIDE_EMOJI_SCOPE) {
          throw invalid("Choose an emoji from this instance for the sound, or leave it empty.");
        }
        values.emoji = buildCustomEmojiKey(emoji.id);
      } else {
        values.emoji = cleanLabelEmoji(input.emoji, "sound");
      }
    }
    if (input.volume !== undefined) {
      const volume = Number(input.volume);
      if (!Number.isInteger(volume) || volume < 0 || volume > 100) throw invalid("Volume must be from 0 to 100.");
      values.volume = volume;
    }
    return values;
  }

  static async create(
    serverId: number,
    input: ISoundboardSoundInput & { mediaId?: unknown; durationMs?: unknown },
    actorId: number,
  ): Promise<ISoundboardSound> {
    const limits = ConfigLibrary.getSoundboardConfig();
    const count = await ServerSound.count({ where: { serverId } });
    if (count >= limits.maxSoundsPerServer) {
      throw invalid(`A server can have at most ${limits.maxSoundsPerServer} sounds. Remove one you no longer use.`);
    }
    const values = await this.validate(input, serverId, null);

    const durationMs = Number(input?.durationMs);
    if (!Number.isInteger(durationMs) || durationMs <= 0) throw invalid("Send how long the sound is.");
    if (durationMs > limits.maxDurationMs) {
      throw invalid(`Sounds can be at most ${limits.maxDurationMs / 1000} seconds long.`);
    }

    const mediaId = Number(input?.mediaId);
    const media = Number.isSafeInteger(mediaId)
      ? await MediaService.getOwnedMediaById(mediaId, actorId, MediaType.SOUNDBOARD_SOUND, "pending")
      : null;
    if (!media) throw invalid("Upload the sound again; that file is not available.");

    const sound = await database.sequelize.transaction(async (transaction: any) => {
      await this.lockServer(serverId, transaction);
      await this.checkCategory(values, serverId, transaction);
      const created = await ServerSound.create(
        { ...values, guid: generateGuid("sound"), serverId, mediaId: media.id, durationMs, createdBy: actorId },
        { transaction },
      );
      await MediaService.markMedia([media.id], "linked", transaction);
      return created;
    });

    await AuditLogService.record(serverId, actorId, "soundboard_create", {
      type: "sound",
      id: sound.id,
      name: sound.name,
    });
    return this.announce(serverId, sound.id);
  }

  static async update(sound: any, input: ISoundboardSoundInput, actorId: number): Promise<ISoundboardSound> {
    const values = await this.validate(input, sound.serverId, sound);
    await database.sequelize.transaction(async (transaction: any) => {
      await this.lockServer(sound.serverId, transaction);
      await this.checkCategory(values, sound.serverId, transaction);
      sound = await ServerSound.findByPk(sound.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!sound) throw invalid("That sound no longer exists.");
      await sound.update(values, { transaction });
    });
    await AuditLogService.record(
      sound.serverId,
      actorId,
      "soundboard_update",
      { type: "sound", id: sound.id, name: sound.name },
      { changed: Object.keys(values) },
    );
    return this.announce(sound.serverId, sound.id);
  }

  static async remove(sound: any, actorId: number): Promise<void> {
    await database.sequelize.transaction(async (transaction: any) => {
      await ServerSound.destroy({ where: { id: sound.id }, transaction });
      await MediaService.markMedia([sound.mediaId], "removed", transaction);
    });
    await MediaService.purgeRemoved([sound.mediaId]);
    await AuditLogService.record(sound.serverId, actorId, "soundboard_delete", {
      type: "sound",
      id: sound.id,
      name: sound.name,
    });
    await this.announce(sound.serverId);
  }

  /** Delete a server's sounds, returning file IDs for its media cleanup. */
  static async deleteForServer(serverId: number, transaction: any): Promise<number[]> {
    const sounds = await ServerSound.findAll({ where: { serverId }, attributes: ["mediaId"], transaction });
    await ServerSound.destroy({ where: { serverId }, transaction });
    await ServerSoundCategory.destroy({ where: { serverId }, transaction });
    return sounds.map((sound) => sound.mediaId);
  }

  /** send the server's members the new list, returning the sound asked for */
  private static async announce(serverId: number): Promise<void>;
  private static async announce(serverId: number, soundId: number): Promise<ISoundboardSound>;
  private static async announce(serverId: number, soundId?: number): Promise<ISoundboardSound | void> {
    const sounds = await withLock(`soundboard-announce:${serverId}`, async () => {
      // Finish sending this snapshot before a newer change reads its own list.
      // Otherwise a slow category read can overwrite a later edit in clients.
      const [sounds, layout] = await Promise.all([this.list(serverId), this.layout(serverId)]);
      try {
        await SocketService.emitToServer(serverId, SocketEventType.SOUNDBOARD_UPDATED, {
          serverId,
          sounds,
          ...layout,
        });
      } catch (error) {
        console.error("failed to announce a soundboard update", error);
      }
      return sounds;
    });
    await FederationEvents.soundboardChanged(serverId);
    if (soundId !== undefined) return sounds.find((sound) => sound.id === soundId)!;
  }
}
