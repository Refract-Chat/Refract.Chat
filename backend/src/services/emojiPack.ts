import { IEmojiPack, INSTANCE_WIDE_EMOJI_SCOPE, MAX_EMOJI_PACK_NAME_LENGTH } from "@refract-chat/sdk";
import { Op } from "sequelize";

import { transformMediaObject } from "../lib/media";
import { generateGuid, toEpochMs } from "../lib/utils";
import CustomEmojiService from "./customEmoji";

import database from "../../models";
const { EmojiPack, CustomEmoji, Media } = database;

const MEDIA_INCLUDE = {
  model: Media,
  as: "mediaObject",
  attributes: ["id", "guid", "mediaType", "mediaSize", "storageUrl", "fileName", "extension", "createdAt"],
};

const EMOJI_INCLUDE = {
  model: CustomEmoji,
  as: "emojis",
  required: false,
  include: [MEDIA_INCLUDE],
};

/**
 * Turn a pack name into a stable slug.
 *
 * Per-user enable/disable is stored against the slug rather than the id, so the
 * same pack stays off across instances and survives a re-import.
 */
export function slugifyPackName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_EMOJI_PACK_NAME_LENGTH)
    .replace(/-+$/g, "");

  return slug.length > 0 ? slug : "pack";
}

/**
 * Derive a pack name from an uploaded archive filename.
 *
 * Packs are distributed as `<id>-<name>-emojigg-pack.zip` and similar, so the
 * numeric prefix and the distributor suffix are both dropped to leave something
 * a human would actually call the pack.
 */
export function derivePackName(filename: string): string {
  const base = filename.replace(/\\/g, "/").split("/").pop() ?? filename;

  let name = base.replace(/\.[a-z0-9]+$/i, "");
  name = name.replace(/^\d+[-_]/, "");
  name = name.replace(/[-_](emojigg|emoji\.gg|discord|bttv|7tv)?[-_]?pack$/i, "");
  name = name.replace(/[-_]+/g, " ").trim();

  if (name.length === 0) return "Imported";

  // title case the first letter only; emote pack names are rarely prose
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function toApiPack(pack: any): IEmojiPack {
  const plain = typeof pack.toJSON === "function" ? pack.toJSON() : pack;

  return {
    id: plain.id,
    guid: plain.guid,
    name: plain.name,
    slug: plain.slug,
    serverId: plain.serverId,
    position: plain.position,
    createdBy: plain.createdBy,
    createdAt: toEpochMs(plain.createdAt) as number,
    updatedAt: toEpochMs(plain.updatedAt) as number,
    emojis: (plain.emojis ?? [])
      .map((emoji: any) => ({
        id: emoji.id,
        guid: emoji.guid,
        name: emoji.name,
        serverId: emoji.serverId,
        packId: emoji.packId ?? null,
        media: transformMediaObject(emoji.mediaObject),
        createdBy: emoji.createdBy,
        createdAt: toEpochMs(emoji.createdAt) as number,
        updatedAt: toEpochMs(emoji.updatedAt) as number,
      }))
      .sort((a: any, b: any) => a.name.localeCompare(b.name)),
  };
}

export default class EmojiPackService {
  /** Packs visible to a member of `serverId`, each with its emoji. */
  static async listVisible(serverId: number = INSTANCE_WIDE_EMOJI_SCOPE): Promise<IEmojiPack[]> {
    const scopes =
      serverId === INSTANCE_WIDE_EMOJI_SCOPE ? [INSTANCE_WIDE_EMOJI_SCOPE] : [INSTANCE_WIDE_EMOJI_SCOPE, serverId];

    const packs = await EmojiPack.findAll({
      where: { serverId: { [Op.in]: scopes } },
      include: [EMOJI_INCLUDE],
      order: [
        ["position", "ASC"],
        ["name", "ASC"],
      ],
    });

    return packs.map(toApiPack);
  }

  static async getById(packId: number): Promise<IEmojiPack | null> {
    const pack = await EmojiPack.findByPk(packId, { include: [EMOJI_INCLUDE] });
    return pack ? toApiPack(pack) : null;
  }

  /** A pack in `serverId`'s scope, without its emoji, for adding to; null when there is none. */
  static async findInScope(
    packId: number,
    serverId: number = INSTANCE_WIDE_EMOJI_SCOPE,
  ): Promise<{ id: number; slug: string; name: string } | null> {
    const pack = await EmojiPack.findOne({ where: { id: packId, serverId }, attributes: ["id", "slug", "name"] });
    return pack ? { id: pack.id, slug: pack.slug, name: pack.name } : null;
  }

  /**
   * Find a pack by name, or create it.
   *
   * Used by the importer so dropping `pepe-pack.zip` twice adds to the existing
   * Pepe pack rather than creating a second one beside it.
   */
  static async findOrCreateByName(payload: {
    name: string;
    createdBy: number;
    serverId?: number;
  }): Promise<{ id: number; slug: string; name: string }> {
    const serverId = payload.serverId ?? INSTANCE_WIDE_EMOJI_SCOPE;
    const name = payload.name.trim().slice(0, MAX_EMOJI_PACK_NAME_LENGTH) || "Imported";
    const slug = slugifyPackName(name);

    const existing = await EmojiPack.findOne({ where: { slug, serverId } });
    if (existing) {
      return { id: existing.id, slug: existing.slug, name: existing.name };
    }

    const highest = await EmojiPack.max("position", { where: { serverId } });
    const position = Number.isFinite(highest) ? Number(highest) + 1 : 0;

    const created = await EmojiPack.create({
      guid: generateGuid("emojipack"),
      name,
      slug,
      serverId,
      position,
      createdBy: payload.createdBy,
    });

    return { id: created.id, slug: created.slug, name: created.name };
  }

  static async rename(packId: number, name: string): Promise<IEmojiPack | null> {
    const pack = await EmojiPack.findByPk(packId);
    if (!pack) return null;

    const trimmed = name.trim().slice(0, MAX_EMOJI_PACK_NAME_LENGTH);
    if (trimmed.length === 0) {
      throw new Error("Pack name is required");
    }

    const slug = slugifyPackName(trimmed);
    const clash = await EmojiPack.findOne({
      where: { slug, serverId: pack.serverId, id: { [Op.ne]: packId } },
    });
    if (clash) {
      throw new Error("Pack name already in use");
    }

    await pack.update({ name: trimmed, slug });
    return this.getById(packId);
  }

  /** Removing a pack removes its emoji, their reactions and their image files. */
  static async remove(packId: number): Promise<boolean> {
    let removed = 0;
    await CustomEmojiService.removeWhere({ packId }, async (transaction) => {
      removed = await EmojiPack.destroy({ where: { id: packId }, transaction });
    });
    return removed > 0;
  }
}
