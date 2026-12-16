import type { ICustomEmoji } from "@refract-chat/sdk";
import { transformMediaObject } from "./media";
import { toEpochMs } from "./utils";

/** The same emoji shape is used in the catalogue and in message reactions. */
export function transformCustomEmoji(emoji: any): ICustomEmoji {
  const plain = typeof emoji.toJSON === "function" ? emoji.toJSON() : emoji;
  return {
    id: plain.id,
    guid: plain.guid,
    name: plain.name,
    serverId: plain.serverId,
    packId: plain.packId ?? null,
    media: transformMediaObject(plain.mediaObject),
    createdBy: plain.createdBy,
    createdAt: toEpochMs(plain.createdAt) as number,
    updatedAt: toEpochMs(plain.updatedAt) as number,
  };
}
