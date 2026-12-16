import {
  IFederatedSoundboard,
  ISoundboardSound,
  ISoundboardCategory,
  MediaType,
  SocketEventType,
  guidInstance,
  parseCustomEmojiKey,
} from "@refract-chat/sdk";

import database from "../../models";
import { ApplicationError } from "../lib/applicationError";
import { getMediaApiUrl } from "../lib/media";
import { appLogger } from "../middleware/logging";
import { withLock } from "../redis/locks";
import storage from "../redis/redis";
import SocketService from "../services/socket";
import FederationClient from "./client";
import FederationMedia from "./media";
import FederationPolicy from "./policy";

const { Server, ServerSound, ServerSoundCategory, Media, User } = database;

type Soundboard = { sounds: ISoundboardSound[]; categories: ISoundboardCategory[]; uncategorizedPosition?: number };

/**
 * A server keeps its own sounds. Each instance with members in it syncs them
 * once, when it joins or refreshes the server, then is sent each change
 * (`server.soundboard.updated`); its members are served that copy, never by
 * asking the server's instance on opening the soundboard.
 */
export default class FederationSoundboard {
  /** at the version it is at now: reading it never makes it look changed */
  static async describe(server: any): Promise<IFederatedSoundboard> {
    return withLock(`soundboard-source:${server.guid}`, async () => {
      const [categories, layout] = await Promise.all([
        ServerSoundCategory.findAll({
          where: { serverId: server.id },
          order: [
            ["position", "ASC"],
            ["name", "ASC"],
          ],
        }),
        Server.findByPk(server.id, { attributes: ["soundboardUncategorizedPosition"] }),
      ]);
      const uncategorizedPosition = layout?.soundboardUncategorizedPosition;
      const categoryIds = new Set(categories.map((category: any) => category.id));
      const sounds = await ServerSound.findAll({
        where: { serverId: server.id },
        include: [{ model: Media, as: "mediaObject", required: true, where: { status: "linked", instanceId: null } }],
        order: [["name", "ASC"]],
      });
      return {
        serverGuid: server.guid,
        version: await storage.federation.soundboardVersion(server.guid),
        categories: categories.map((category: any) => ({ id: category.id, guid: category.guid, name: category.name })),
        ...(uncategorizedPosition === null || uncategorizedPosition === undefined ? {} : { uncategorizedPosition }),
        sounds: sounds.map((sound: any) => ({
          id: sound.id,
          guid: sound.guid,
          categoryId: categoryIds.has(sound.categoryId) ? sound.categoryId : null,
          name: sound.name,
          // Custom emoji IDs belong to their instance; never render a coincident local ID.
          emoji: sound.emoji && parseCustomEmojiKey(sound.emoji) === null ? sound.emoji : null,
          volume: sound.volume,
          durationMs: sound.durationMs,
          media: FederationMedia.toRef(sound.mediaObject),
          createdAt: new Date(sound.createdAt).toISOString(),
        })),
      };
    });
  }

  static async list(server: any, userId: number): Promise<ISoundboardSound[]> {
    return (await this.board(server, userId)).sounds;
  }

  /** what is synced here; asked of the server's instance only if it never has been */
  static async board(server: any, userId: number): Promise<Soundboard> {
    const held = await storage.federation.receivedSoundboard(server.guid);
    if (held)
      return { sounds: held.sounds, categories: held.categories, uncategorizedPosition: held.uncategorizedPosition };
    // a server joined before soundboards were synced, or one whose copy lapsed
    const user = await User.findByPk(userId, { attributes: ["guid"] });
    return this.sync(server, user.guid);
  }

  /** On joining or refreshing a server: its soundboard comes with it, without holding that up. */
  static syncInBackground(server: any, actorGuid: string): void {
    // anyone with it open hears of a change a refresh caught
    this.sync(server, actorGuid, true).catch((error) =>
      appLogger.warn("[federation] could not sync soundboard", { serverGuid: server.guid, error: error?.message }),
    );
  }

  /** Ask the server's instance for its soundboard, as a member here (`actorGuid`) may see it. */
  static async sync(server: any, actorGuid: string, announce = false): Promise<Soundboard> {
    const domain = guidInstance(server.guid);
    FederationPolicy.assertAllowed(domain);
    const snapshot = await FederationClient.request(
      domain,
      "GET",
      `/servers/${encodeURIComponent(server.guid)}/soundboard`,
      {
        actor: actorGuid,
        expect: "serverSoundboard",
      },
    );
    if (snapshot.serverGuid !== server.guid)
      throw new ApplicationError(
        "federation_instance_unreachable",
        "That instance returned another server's soundboard.",
        502,
      );
    return this.receive(server, snapshot, announce);
  }

  /** Apply only the owner's updates, without ever creating a server on their behalf. */
  static async apply(instance: any, snapshot: IFederatedSoundboard): Promise<void> {
    const server = await Server.findOne({ where: { guid: snapshot.serverGuid, instanceId: instance.id } });
    if (server) await this.receive(server, snapshot, true);
  }

  private static async receive(server: any, snapshot: IFederatedSoundboard, announce: boolean): Promise<Soundboard> {
    return withLock(`soundboard-received:${server.guid}`, async () => {
      const previous = await storage.federation.receivedSoundboard(server.guid);
      // the same version again (a sync with nothing new, a repeated delivery) or an older one changes nothing
      if (previous && snapshot.version <= previous.version) {
        return {
          sounds: previous.sounds,
          categories: previous.categories,
          uncategorizedPosition: previous.uncategorizedPosition,
        };
      }
      const categories = (snapshot.categories ?? []).map((category) => ({ ...category, serverId: server.id }));
      const categoryIds = new Set(categories.map((category) => category.id));
      const sounds: ISoundboardSound[] = [];
      for (const sound of snapshot.sounds) {
        const media = await FederationMedia.upsertRef(sound.media);
        if (!media || media.status !== "linked" || media.mediaType !== MediaType.SOUNDBOARD_SOUND) continue;
        sounds.push({
          id: sound.id,
          guid: sound.guid,
          serverId: server.id,
          serverGuid: server.guid,
          categoryId: categoryIds.has(sound.categoryId!) ? sound.categoryId : null,
          name: sound.name,
          emoji: sound.emoji,
          volume: sound.volume,
          durationMs: sound.durationMs,
          url: getMediaApiUrl(media),
          createdBy: null,
          createdAt: sound.createdAt,
        });
      }
      const { uncategorizedPosition } = snapshot;
      await storage.federation.rememberReceivedSoundboard(server.guid, {
        version: snapshot.version,
        sounds,
        categories,
        uncategorizedPosition,
      });
      if (announce)
        await SocketService.emitToServer(server.id, SocketEventType.SOUNDBOARD_UPDATED, {
          serverId: server.id,
          sounds,
          categories,
          uncategorizedPosition,
        });
      return { sounds, categories, uncategorizedPosition };
    });
  }
}
