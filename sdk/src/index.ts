import { RESTClient } from "./client.js";

import { InstanceEndpoint } from "./endpoints/instance.js";
import { AuthEndpoint } from "./endpoints/auth.js";
import { ServerEndpoint } from "./endpoints/server.js";
import { ChannelEndpoint } from "./endpoints/channel.js";
import { MessageEndpoint } from "./endpoints/message.js";
import { UserEndpoint } from "./endpoints/user.js";
import { FriendsEndpoint } from "./endpoints/friends.js";
import { MediaEndpoint } from "./endpoints/media.js";
import { EmojiEndpoint } from "./endpoints/emoji.js";
import { AdminEndpoint } from "./endpoints/admin.js";
import { RoleEndpoint } from "./endpoints/role.js";
import { LiveEndpoint } from "./endpoints/live.js";
import { ReadEndpoint } from "./endpoints/read.js";
import { PeerEndpoint } from "./endpoints/peer.js";
import { ModerationEndpoint } from "./endpoints/moderation.js";
import { NotificationEndpoint } from "./endpoints/notification.js";
import { GifEndpoint } from "./endpoints/gif.js";
import { SearchEndpoint } from "./endpoints/search.js";
import { BadgeEndpoint } from "./endpoints/badge.js";
import { SoundboardEndpoint } from "./endpoints/soundboard.js";
import { ActivityEndpoint } from "./endpoints/activity.js";
import { BotEndpoint } from "./endpoints/bot.js";
import { VaultEndpoint } from "./endpoints/vault.js";
import { CalendarEndpoint } from "./endpoints/calendar.js";

// combined api service that groups all endpoints
export class ApiService extends RESTClient {
  public vault: VaultEndpoint;
  public instance: InstanceEndpoint;
  public auth: AuthEndpoint;
  public server: ServerEndpoint;
  public channel: ChannelEndpoint;
  public message: MessageEndpoint;
  public user: UserEndpoint;
  public friends: FriendsEndpoint;
  public media: MediaEndpoint;
  public emoji: EmojiEndpoint;
  public admin: AdminEndpoint;
  public role: RoleEndpoint;
  public live: LiveEndpoint;
  public read: ReadEndpoint;
  public peer: PeerEndpoint;
  public moderation: ModerationEndpoint;
  public notifications: NotificationEndpoint;
  public gifs: GifEndpoint;
  public search: SearchEndpoint;
  public badges: BadgeEndpoint;
  public soundboard: SoundboardEndpoint;
  public activity: ActivityEndpoint;
  public bots: BotEndpoint;
  public calendar: CalendarEndpoint;

  constructor() {
    super();
    // initialize all endpoints with this client instance
    this.instance = new InstanceEndpoint(this);
    this.auth = new AuthEndpoint(this);
    this.server = new ServerEndpoint(this);
    this.channel = new ChannelEndpoint(this);
    this.message = new MessageEndpoint(this);
    this.user = new UserEndpoint(this);
    this.friends = new FriendsEndpoint(this);
    this.media = new MediaEndpoint(this);
    this.emoji = new EmojiEndpoint(this);
    this.admin = new AdminEndpoint(this);
    this.role = new RoleEndpoint(this);
    this.live = new LiveEndpoint(this);
    this.read = new ReadEndpoint(this);
    this.peer = new PeerEndpoint(this);
    this.moderation = new ModerationEndpoint(this);
    this.notifications = new NotificationEndpoint(this);
    this.gifs = new GifEndpoint(this);
    this.search = new SearchEndpoint(this);
    this.badges = new BadgeEndpoint(this);
    this.soundboard = new SoundboardEndpoint(this);
    this.activity = new ActivityEndpoint(this);
    this.bots = new BotEndpoint(this);
    this.vault = new VaultEndpoint(this);
    this.calendar = new CalendarEndpoint(this);
  }
}

// singleton instance
const api = new ApiService();

export { api };
export default api;
export * from "./mentions.js";
export * from "./configKeys.js";
export * from "./reactions.js";

// GIFs placed inline in message text
export * from "./gifs.js";

// checking and scoping custom profile CSS, on the server and in every viewer
export * from "./profileCss.js";

// who should be told about a message, given their notification settings
export * from "./notifications.js";
export * from "./pushRelay.js";

// push notifications: sealing them for one phone, and what each account wants pushed
export * from "./pushCrypto.js";
export * from "./pushPreferences.js";

// the person's vault, and conversations encrypted with its keys (website/src/docs/internals/e2ee.md)
export * from "./vaultCrypto.js";
export * from "./conversationCrypto.js";

// a message as one line of preview text, spoilers hidden
export * from "./messagePreview.js";
export * from "./messageLinks.js";
// the languages a code block can be coloured as; the highlighter is `@refract-chat/sdk/highlight`
export * from "./codeLanguages.js";

// the socket events that change messages: reading their payloads, and applying them to a message
export * from "./messageEvents.js";
export * from "./queuedMessages.js";
export * from "./federationDelivery.js";

// checking a poll before it is sent, and whether one is still open
export * from "./polls.js";

// auto-assigned badges: the condition builder's catalog, and checking someone against a rule
export * from "./badgeRules.js";

// who is in which call, kept current from live data and socket events
export * from "./voicePresence.js";
export * from "./entranceSound.js";
export * from "./soundboardData.js";

// picture shapes as SVG paths, for clients that draw rather than mask them
export * from "./avatarShapes.js";

// turning a picture before cropping it: where the crop sits, for the framing client and the cutting server
export * from "./imageRotation.js";

// Fusion's colours and the colour themes, and resolving them (with colour CSS) for clients without a browser
export * from "./colorThemes.js";

// slow-mode wording and countdowns
export * from "./slowMode.js";

// how a member list is grouped by role and presence
export * from "./memberGroups.js";

// the order a server's channels and categories are shown in
export * from "./channelLayout.js";

// one owner for a call's connect, authorize and publish steps, shared by the web and mobile clients
export * from "./rtcSession.js";

// how an activity's page and Refract talk: Refract's side of it
export * from "./activity.js";

// GUIDs and user@instance addresses, the identifiers that cross instance boundaries
export * from "./guid.js";
export * from "./loginHandoff.js";

export { socketManager, SocketManager } from "./socket.js";

// per-user setting update shape, used when writing settings
export type { IPeerSettingUpdate } from "./endpoints/peer.js";
export type { IServerNotificationUpdate, IChannelNotificationUpdate } from "./endpoints/notification.js";
export type { IBanOptions } from "./endpoints/moderation.js";
export type { ISearchMessagesOptions } from "./endpoints/search.js";
export { EmojiImportError } from "./endpoints/emoji.js";
export { MAX_BAN_SECONDS, MAX_BAN_HIDE_MESSAGES_SECONDS } from "./endpoints/moderation.js";

// export token tools
export * from "./token.js";

// explicitly re-export all const values and types from the types folder
export * from "./types/index.js";

// re-export permission helper functions
export {
  combineServerPermissions,
  combineChannelPermissions,
  mergeAllowDenyPermissions,
  expandServerPermissions,
  normalizeServerPermissions,
  hasServerPermission,
  hasAnyServerPermission,
  hasChannelPermission,
  privateChannelPermissions,
  serializePermissions,
  deserializePermissions,
  parsePermissionMask,
} from "./permissions.js";

// how permissions are grouped for people editing roles
export * from "./permissionCatalog.js";
export * from "./voiceAfk.js";
export * from "./serverWelcome.js";
export * from "./serverInvites.js";
export * from "./calendar.js";
export * from "./voiceState.js";
export * from "./voiceAuthorization.js";
export * from "./typing.js";
export * from "./volume.js";
export * from "./location.js";
export * from "./emojis.js";
export * from "./emojiPicker.js";
export * from "./emojiUsage.js";
export * from "./soundboardGroups.js";
export * from "./hotkeys.js";

export type { AxiosError, AxiosInstance, AxiosRequestConfig } from "axios";
