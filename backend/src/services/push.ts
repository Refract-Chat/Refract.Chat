import {
  PUSH_PAYLOAD_MAX_BYTES,
  PUSH_RELAY_MAX_PUSHES,
  calendarMinutesUntil,
  encryptPushPayload,
  messagePreviewText,
  parseMentions,
  pushPayloadSize,
  resolvePushPreferences,
  type ICalendarReminder,
  type IPushDeviceTestResponse,
  type IPushPayload,
  type IPushPreferences,
  type MessageMention,
} from "@refract-chat/sdk";

import database from "../../models";
import { BASE_URL, INSTANCE_DOMAIN } from "../lib/const";
import { callPushAllowed, eventPushAllowed, messagePushKind, type IPushRecipient } from "../lib/pushRules";
import { transformMediaObject } from "../lib/media";
import { appLogger } from "../middleware/logging";
import storage from "../redis/redis";
import FriendshipService from "./friendship";
import NotificationSettingService from "./notificationSetting";
import PermissionService from "./permission";
import PushDeviceService, { type PushTarget } from "./pushDevice";
import PushQueue, { type IPushJob } from "./pushQueue";
import PushRelayService, { PushRelayError } from "./pushRelay";
import SocketService from "./socket";
import UserPeerSettingService from "./userPeerSetting";

const {
  CalendarEvent,
  CalendarInvitation,
  CalendarReminder,
  Channel,
  ChannelMember,
  ChannelRead,
  Media,
  Message,
  MessageMedia,
  Server,
  ServerMember,
  ServerRole,
  User,
} = database;

/** Set while the relay has said to slow down; pushes are dropped rather than sent late. */
const BACKOFF_KEY = "push:relay_backoff";
const TITLE_MAX = 120;
const BODY_MAX = 400;
/** How long the same relay problem goes unlogged after it was last logged. */
const PROBLEM_LOG_WINDOW_MS = 10 * 60 * 1000;
/** Direct messages and calls go first when a batch has to be split, then mentions, then the rest. */
const PRIORITY = {
  incoming_call: 0,
  direct: 1,
  event_reminder: 1,
  mention: 2,
  event_invitation: 2,
  message: 3,
  test: 0,
} as const;

interface IOutgoing {
  target: PushTarget;
  payload: IPushPayload;
  priority: number;
}

const pending = new Set<Promise<void>>();
const problemLoggedAt = new Map<string, number>();

/** Retry a message's pushes: the relay refused before sending any of them. */
class RetryablePushError extends Error {}

const truncate = (text: string, max: number) => {
  const characters = Array.from(text);
  return characters.length > max
    ? `${characters
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`
    : text;
};

const parsePreferences = (raw: unknown): IPushPreferences => {
  try {
    return resolvePushPreferences(typeof raw === "string" ? JSON.parse(raw) : (raw as any));
  } catch {
    return resolvePushPreferences(null);
  }
};

/** The origin phones signed in to this instance compare pushes against. */
function instanceUrl(): string {
  try {
    if (BASE_URL) return new URL(BASE_URL).origin;
  } catch {
    // fall through to the instance's domain
  }
  return `https://${INSTANCE_DOMAIN}`;
}

const nameOf = (user: any, nickname?: string | null) =>
  nickname?.trim() || user?.displayName?.trim() || user?.username || "Someone";

/**
 * Push notifications to people's phones, end-to-end encrypted to each device.
 *
 * Messages and calls are queued as they happen; working out who is told,
 * encrypting a copy for each of their phones and handing those to the relay
 * happen off the request. The relay and Google or Apple only ever carry the
 * device and ciphertext.
 */
export default class PushService {
  /** Push a new message to whoever should hear of it. Never throws: the message is sent either way. */
  static queueMessage(messageId: number): void {
    this.queue({ kind: "message", messageId });
  }

  /** Ring the other members of a conversation on their phones. */
  static queueCall(channelId: number, callerId: number): void {
    this.queue({ kind: "call", channelId, callerId, startedAt: Date.now() });
  }

  /**
   * Tell someone's phones they were invited to an event. The caller has
   * already asked whether the event may alert them at all (`calendarAlertsAllowed`).
   */
  static queueEventInvitation(invitationId: number): void {
    this.queue({ kind: "event_invitation", invitationId });
  }

  /** Remind someone's phones that an event they are going to is about to start. */
  static queueEventReminder(reminder: ICalendarReminder): void {
    this.queue({
      kind: "event_reminder",
      reminderId: reminder.id,
      userId: reminder.userId,
      serverId: reminder.serverId,
      serverName: reminder.serverName,
      eventId: reminder.event.id,
      eventName: reminder.event.name,
      startsAt: reminder.event.startsAt,
      canSnooze: reminder.canSnooze,
    });
  }

  private static queue(job: IPushJob): void {
    const run = (async () => {
      try {
        if (!(await PushRelayService.isConfigured())) return;
        if (PushQueue.inline) await this.process(job);
        else await PushQueue.add(job);
      } catch (error) {
        appLogger.error("[push] could not be sent", {
          kind: job.kind,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
    pending.add(run);
    void run.finally(() => pending.delete(run));
  }

  /** Test seam: wait for pushes already queued to be worked out and sent. */
  static async idle(): Promise<void> {
    while (pending.size) await Promise.all([...pending]);
  }

  /** The queue's worker. Throws only to have a message's job retried. */
  static async process(job: IPushJob): Promise<void> {
    if (job.kind === "message") await this.processMessage(job.messageId);
    else if (job.kind === "call") await this.processCall(job);
    else if (job.kind === "event_invitation") await this.processEventInvitation(job.invitationId);
    else await this.processEventReminder(job);
  }

  /**
   * The phones an event's push goes to and how their owner wants it worded.
   * Null when they have none switched on, or their phone settings hold it
   * back: pushes off, events off, Do Not Disturb, or active on another client.
   */
  private static async eventAudience(
    userId: number,
  ): Promise<{ targets: PushTarget[]; preferences: IPushPreferences } | null> {
    const targets = await PushDeviceService.targetsFor([userId]);
    if (targets.length === 0) return null;
    const [user, lastActive] = await Promise.all([
      User.findByPk(userId, { attributes: ["id", "preferences", "chosenStatus"] }),
      SocketService.getLastActiveAt([userId]),
    ]);
    if (!user) return null;
    const preferences = parsePreferences(user.preferences);
    const recipient: IPushRecipient = {
      userId,
      preferences,
      status: user.chosenStatus ?? null,
      lastActiveAt: lastActive.get(userId),
    };
    return eventPushAllowed(recipient) ? { targets, preferences } : null;
  }

  private static async processEventInvitation(invitationId: number): Promise<void> {
    const invitation = await CalendarInvitation.findByPk(invitationId);
    // answered or opened on another client since it was sent: nothing left to tell
    if (!invitation || invitation.status !== "pending" || invitation.readAt) return;
    const [event, server, inviter, membership] = await Promise.all([
      CalendarEvent.findByPk(invitation.eventId, { attributes: ["id", "name", "startsAt", "endsAt", "allDay"] }),
      Server.findByPk(invitation.serverId, { attributes: ["id", "name"] }),
      User.findByPk(invitation.invitedBy, { attributes: ["id", "username", "displayName"] }),
      ServerMember.findOne({
        where: { serverId: invitation.serverId, userId: invitation.invitedBy },
        attributes: ["nickname"],
      }),
    ]);
    if (!event || !server || new Date(event.endsAt).getTime() <= Date.now()) return;
    const audience = await this.eventAudience(invitation.userId);
    if (!audience) return;

    const { preview } = audience.preferences;
    const inviterName = nameOf(inviter, membership?.nickname);
    const [title, body] =
      preview === "none"
        ? ["Event invitation", "Open Refract to see it."]
        : [
            `Event invitation · ${server.name}`,
            preview === "sender"
              ? `${inviterName} invited you to an event`
              : `${inviterName} invited you to ${event.name}`,
          ];
    await this.deliver(
      audience.targets.map((target) => ({
        target,
        priority: PRIORITY.event_invitation,
        payload: this.fit({
          v: 1,
          type: "event_invitation",
          instanceUrl: instanceUrl(),
          userId: target.userId,
          serverId: server.id,
          eventId: event.id,
          invitationId: invitation.id,
          title,
          body: truncate(body, BODY_MAX),
          preview,
          // the phone writes the day and time in its own timezone, where the preview shows details
          ...(preview === "full" ? { startsAt: new Date(event.startsAt).toISOString(), allDay: !!event.allDay } : {}),
          sentAt: Date.now(),
        }),
      })),
      true,
    );
  }

  private static async processEventReminder(job: Extract<IPushJob, { kind: "event_reminder" }>): Promise<void> {
    const now = Date.now();
    // started, dismissed, or the attendee was removed since the sweep sent it
    if (new Date(job.startsAt).getTime() <= now) return;
    const reminder = await CalendarReminder.findOne({
      where: { id: job.reminderId, userId: job.userId, eventId: job.eventId, dismissedAt: null },
      attributes: ["id"],
    });
    if (!reminder) return;
    const audience = await this.eventAudience(job.userId);
    if (!audience) return;

    const { preview } = audience.preferences;
    const minutes = calendarMinutesUntil(job.startsAt, now);
    const starts = `starts in ${minutes} minute${minutes === 1 ? "" : "s"}`;
    const [title, body] =
      preview === "none"
        ? ["Event reminder", "Open Refract to see it."]
        : [
            `Event reminder · ${job.serverName}`,
            preview === "sender" ? `An event ${starts}` : `${job.eventName} ${starts}`,
          ];
    await this.deliver(
      audience.targets.map((target) => ({
        target,
        priority: PRIORITY.event_reminder,
        payload: this.fit({
          v: 1,
          type: "event_reminder",
          instanceUrl: instanceUrl(),
          userId: target.userId,
          serverId: job.serverId,
          eventId: job.eventId,
          reminderId: job.reminderId,
          canSnooze: job.canSnooze,
          title,
          body: truncate(body, BODY_MAX),
          preview,
          sentAt: now,
        }),
      })),
      true,
    );
  }

  private static async processMessage(messageId: number): Promise<void> {
    const message = await Message.findByPk(messageId);
    if (!message || message.hiddenReason) return;
    const channel = await Channel.findByPk(message.channelId, { attributes: ["id", "serverId", "type", "name"] });
    if (!channel) return;
    const serverId: number | null = channel.serverId ?? null;
    const senderId: number | null = message.createdBy;

    // only people with a phone switched on can be pushed to; start from them rather than everyone in a server
    const owners = await PushDeviceService.ownersWithDevices(senderId ?? undefined);
    if (owners.length === 0) return;
    let candidates = (
      serverId == null
        ? await ChannelMember.findAll({ where: { channelId: channel.id, userId: owners }, attributes: ["userId"] })
        : await ServerMember.findAll({ where: { serverId, userId: owners }, attributes: ["userId"] })
    ).map((member) => member.userId as number);
    if (serverId != null && candidates.length)
      candidates = await PermissionService.filterUsersWhoCanView(channel, candidates);
    if (candidates.length === 0) return;

    const [users, settings, mutedBy, blocked, reads, lastActive] = await Promise.all([
      User.findAll({ where: { id: candidates }, attributes: ["id", "preferences", "chosenStatus"] }),
      serverId == null
        ? Promise.resolve(new Map())
        : NotificationSettingService.loadForChannel(candidates, serverId, channel.id),
      senderId === null
        ? Promise.resolve(new Set<number>())
        : UserPeerSettingService.getUsersMutingPeer(senderId, candidates),
      senderId === null ? Promise.resolve(new Set<number>()) : FriendshipService.getBlockedPartnerIds(senderId),
      ChannelRead.findAll({
        where: { channelId: channel.id, userId: candidates },
        attributes: ["userId", "lastReadAt"],
      }),
      SocketService.getLastActiveAt(candidates),
    ]);
    const readAt = new Map<number, number>(reads.map((read) => [read.userId, new Date(read.lastReadAt).getTime()]));
    const sentAt = new Date(message.createdAt).getTime();
    const fields = {
      serverId,
      mentionUserIds: message.mentionUserIds ?? null,
      mentionDirectUserIds: message.mentionDirectUserIds ?? null,
      mentionRoleUserIds: message.mentionRoleUserIds ?? null,
      mentionEveryone: !!message.mentionEveryone,
    };

    const recipients = new Map<number, { kind: "message" | "mention"; preferences: IPushPreferences }>();
    for (const user of users) {
      const preferences = parsePreferences(user.preferences);
      const kind = messagePushKind(fields, {
        userId: user.id,
        preferences,
        status: user.chosenStatus ?? null,
        lastActiveAt: lastActive.get(user.id),
        mutedSender: mutedBy.has(user.id),
        blocked: blocked.has(user.id),
        alreadyRead: (readAt.get(user.id) ?? 0) >= sentAt,
        server: settings.get(user.id)?.server ?? null,
        channel: settings.get(user.id)?.channel ?? null,
      });
      if (kind) recipients.set(user.id, { kind, preferences });
    }
    if (recipients.size === 0) return;

    const text = await this.describeMessage(message, channel, serverId);
    const outgoing: IOutgoing[] = [];
    for (const target of await PushDeviceService.targetsFor([...recipients.keys()])) {
      const { kind, preferences } = recipients.get(target.userId)!;
      const [title, body] = this.presentMessage(text, kind, preferences, serverId == null);
      outgoing.push({
        target,
        priority: serverId == null ? PRIORITY.direct : PRIORITY[kind],
        payload: this.fit({
          v: 1,
          type: kind,
          instanceUrl: instanceUrl(),
          userId: target.userId,
          channelId: channel.id,
          serverId,
          messageId: message.id,
          title,
          body,
          preview: preferences.preview,
          ...(preferences.preview !== "none" && text.person ? { sender: text.person } : {}),
          ...(preferences.preview !== "none" && text.place ? { conversationTitle: text.place } : {}),
          sentAt: Date.now(),
        }),
      });
    }
    await this.deliver(outgoing, true);
  }

  /** The words a message's pushes are made of, worked out once for everyone. */
  private static async describeMessage(message: any, channel: any, serverId: number | null) {
    const mentions = parseMentions(message.content ?? "");
    const userIds = [
      ...new Set([message.createdBy, ...mentions.filter((m) => m.type === "user").map((m) => m.id!)]),
    ].filter((id): id is number => typeof id === "number");
    const roleIds = [...new Set(mentions.filter((m) => m.type === "role").map((m) => m.id!))] as number[];
    const [users, nicknames, roles, server, memberCount, attachments] = await Promise.all([
      User.findAll({
        where: { id: userIds },
        attributes: ["id", "username", "displayName"],
        include: [{ model: Media, as: "iconMedia", attributes: ["guid", "mediaType", "extension"] }],
      }),
      serverId == null
        ? Promise.resolve([])
        : ServerMember.findAll({ where: { serverId, userId: userIds }, attributes: ["userId", "nickname"] }),
      roleIds.length
        ? ServerRole.findAll({ where: { id: roleIds, serverId }, attributes: ["id", "name"] })
        : Promise.resolve([]),
      serverId == null ? Promise.resolve(null) : Server.findByPk(serverId, { attributes: ["id", "name"] }),
      serverId == null ? ChannelMember.count({ where: { channelId: channel.id } }) : Promise.resolve(0),
      MessageMedia.count({ where: { messageId: message.id } }),
    ]);
    const byId = new Map<number, any>(users.map((user) => [user.id, user]));
    const nicknameOf = new Map<number, string | null>(nicknames.map((member) => [member.userId, member.nickname]));
    const roleName = new Map<number, string>(roles.map((role) => [role.id, role.name]));
    const label = (mention: MessageMention) => {
      if (mention.type === "user") return `@${nameOf(byId.get(mention.id!), nicknameOf.get(mention.id!))}`;
      if (mention.type === "role") return `@${roleName.get(mention.id!) ?? "role"}`;
      return `@${mention.type}`;
    };
    const preview = messagePreviewText(message.content, { mentionLabel: label, maxLength: BODY_MAX });
    const author = message.systemType ? null : byId.get(message.createdBy);
    const senderName = nameOf(author, nicknameOf.get(message.createdBy));
    const media = author?.iconMedia ? transformMediaObject(author.iconMedia) : null;
    let avatarUrl: string | undefined;
    if (media) {
      const url = new URL(media.posterUrl || media.url, instanceUrl());
      // Native background downloads do not use app credentials or insecure HTTP.
      if (url.protocol === "https:" && url.href.length <= 2048) avatarUrl = url.href;
    }
    return {
      person: author
        ? { id: author.id as number, name: truncate(senderName, TITLE_MAX), ...(avatarUrl ? { avatarUrl } : {}) }
        : undefined,
      sender: message.systemType ? (server?.name ?? "Server") : senderName,
      // a server channel, a group conversation, or nothing for two people
      place:
        serverId != null
          ? `#${channel.name ?? "channel"}${server?.name ? ` · ${server.name}` : ""}`
          : memberCount > 2
            ? channel.name?.trim() || "a group chat"
            : null,
      preview:
        preview ||
        (attachments === 1
          ? "Sent an attachment"
          : attachments > 1
            ? `Sent ${attachments} attachments`
            : "Sent a message"),
    };
  }

  /** Title and body as the recipient asked to see them on their lock screen. */
  private static presentMessage(
    text: { sender: string; place: string | null; preview: string },
    kind: "message" | "mention",
    preferences: IPushPreferences,
    direct: boolean,
  ): [string, string] {
    if (preferences.preview === "none")
      return [kind === "mention" ? "New mention" : "New message", "Open Refract to read it."];
    const title = text.place ? `${text.sender} in ${text.place}` : text.sender;
    if (preferences.preview === "sender")
      return [title, kind === "mention" ? "Mentioned you" : direct ? "Sent you a message" : "Sent a message"];
    return [title, text.preview];
  }

  /** Optional avatar/identity details must never crowd out the message or exceed provider limits. */
  private static fit(payload: IPushPayload): IPushPayload {
    let fitted: IPushPayload = {
      ...payload,
      title: truncate(payload.title, TITLE_MAX),
      ...(payload.sender ? { sender: { ...payload.sender, name: truncate(payload.sender.name, TITLE_MAX) } } : {}),
      ...(payload.conversationTitle ? { conversationTitle: truncate(payload.conversationTitle, TITLE_MAX) } : {}),
    };
    if (pushPayloadSize(fitted) > PUSH_PAYLOAD_MAX_BYTES && fitted.sender?.avatarUrl) delete fitted.sender.avatarUrl;
    if (pushPayloadSize(fitted) > PUSH_PAYLOAD_MAX_BYTES) delete fitted.conversationTitle;
    if (pushPayloadSize(fitted) > PUSH_PAYLOAD_MAX_BYTES) delete fitted.sender;
    while (pushPayloadSize(fitted) > PUSH_PAYLOAD_MAX_BYTES && fitted.body.length > 1) {
      fitted = { ...fitted, body: truncate(fitted.body, Math.floor(Array.from(fitted.body).length / 2)) };
    }
    while (pushPayloadSize(fitted) > PUSH_PAYLOAD_MAX_BYTES && fitted.title.length > 1) {
      fitted = { ...fitted, title: truncate(fitted.title, Math.floor(Array.from(fitted.title).length / 2)) };
    }
    return fitted;
  }

  private static async processCall(job: Extract<IPushJob, { kind: "call" }>): Promise<void> {
    const channel = await Channel.findByPk(job.channelId, { attributes: ["id", "serverId", "name"] });
    if (!channel || channel.serverId) return;
    // someone else already in it has answered; the caller alone is still ringing
    const live = await storage.channelLive.getChannelLive(channel.id);
    if ((live?.users ?? []).some((user) => user.id !== job.callerId)) return;

    const owners = await PushDeviceService.ownersWithDevices(job.callerId);
    if (owners.length === 0) return;
    const [members, memberCount] = await Promise.all([
      ChannelMember.findAll({ where: { channelId: channel.id, userId: owners }, attributes: ["userId"] }),
      ChannelMember.count({ where: { channelId: channel.id } }),
    ]);
    const candidates = members.map((member) => member.userId as number);
    if (candidates.length === 0) return;
    const [users, caller, lastActive] = await Promise.all([
      User.findAll({ where: { id: candidates }, attributes: ["id", "preferences", "chosenStatus"] }),
      User.findByPk(job.callerId, { attributes: ["id", "username", "displayName"] }),
      SocketService.getLastActiveAt(candidates),
    ]);
    const callerName = nameOf(caller);
    const allowed = new Map<number, IPushPreferences>();
    for (const user of users) {
      const recipient: IPushRecipient = {
        userId: user.id,
        preferences: parsePreferences(user.preferences),
        status: user.chosenStatus ?? null,
        lastActiveAt: lastActive.get(user.id),
      };
      if (callPushAllowed(recipient)) allowed.set(user.id, recipient.preferences);
    }
    if (allowed.size === 0) return;

    const group = memberCount > 2 ? channel.name?.trim() || "a group chat" : null;
    const outgoing: IOutgoing[] = (await PushDeviceService.targetsFor([...allowed.keys()])).map((target) => {
      const hidden = allowed.get(target.userId)!.preview === "none";
      return {
        target,
        priority: PRIORITY.incoming_call,
        payload: this.fit({
          v: 1,
          type: "incoming_call",
          instanceUrl: instanceUrl(),
          userId: target.userId,
          channelId: channel.id,
          serverId: null,
          title: hidden ? "Incoming call" : group ? `${callerName} in ${group}` : callerName,
          body: hidden ? "Open Refract to answer." : "Incoming call",
          // the phone shows a call that arrives long after this as missed
          sentAt: job.startedAt,
        }),
      };
    });
    await this.deliver(outgoing, false);
  }

  /** Send a device test unless the account has requested unconditional silence. */
  static async sendTest(
    userId: number,
    deviceId: string,
  ): Promise<Omit<IPushDeviceTestResponse, "success"> | "not_found" | "unconfigured"> {
    const user = await User.findByPk(userId, { attributes: ["chosenStatus"] });
    if (user?.chosenStatus === "dnd") return { accepted: false, failure: "do_not_disturb" };
    if (!(await PushRelayService.isConfigured())) return "unconfigured";
    const [target] = await PushDeviceService.targetsFor([userId], deviceId);
    if (!target) return "not_found";
    const payload: IPushPayload = {
      v: 1,
      type: "test",
      instanceUrl: instanceUrl(),
      userId,
      title: "Refract.Chat",
      body: "Notifications are working on this device.",
      sentAt: Date.now(),
    };
    try {
      const { receipt } = await PushRelayService.push({ pushes: [this.seal(target, payload)] });
      const result = receipt.results[0];
      if (result?.error?.tokenInvalid) await PushDeviceService.removeDevices([target.deviceId]);
      return { accepted: result?.status === "accepted", failure: result?.error?.code ?? null };
    } catch (error) {
      if (!(error instanceof PushRelayError)) throw error;
      return { accepted: false, failure: error.code };
    }
  }

  private static seal(target: PushTarget, payload: IPushPayload) {
    return {
      deviceId: target.deviceId,
      platform: target.platform,
      applicationId: target.applicationId,
      token: target.token,
      ...(target.apnsEnvironment ? { apnsEnvironment: target.apnsEnvironment } : {}),
      payload: encryptPushPayload(target.encryptionKey, payload),
    };
  }

  /**
   * Encrypt each push for its device and hand them to the relay in batches,
   * most urgent first. A relay that asks for a pause gets one: pushes meanwhile
   * are dropped, since a notification hours late is worse than none.
   */
  private static async deliver(outgoing: IOutgoing[], retryable: boolean): Promise<void> {
    if (outgoing.length === 0) return;
    if (await storage.client.get(BACKOFF_KEY)) {
      this.logProblem("rate_limited", "[push] relay asked to slow down; pushes dropped until it allows more");
      return;
    }
    outgoing.sort((a, b) => a.priority - b.priority);
    let sent = 0;
    for (let offset = 0; offset < outgoing.length; offset += PUSH_RELAY_MAX_PUSHES) {
      const batch = outgoing.slice(offset, offset + PUSH_RELAY_MAX_PUSHES);
      try {
        const { receipt } = await PushRelayService.push({
          pushes: batch.map(({ target, payload }) => this.seal(target, payload)),
        });
        sent += batch.length;
        const dead = receipt.results.filter((result) => result.error?.tokenInvalid).map((result) => result.deviceId);
        if (dead.length) await PushDeviceService.removeDevices(dead);
        if (receipt.failedCount)
          appLogger.debug("[push] some devices were not reached", {
            accepted: receipt.acceptedCount,
            failed: receipt.failedCount,
          });
      } catch (error) {
        if (!(error instanceof PushRelayError)) throw error;
        if (error.code === "rate_limited") {
          await storage.client.set(BACKOFF_KEY, "1", { EX: Math.max(1, Math.ceil(error.retryAfterSeconds ?? 60)) });
          this.logProblem("rate_limited", "[push] relay quota reached; pushes dropped until it allows more");
          return;
        }
        // nothing went out yet and the relay says so: the whole job can be tried again
        if (retryable && error.retryable && sent === 0) throw new RetryablePushError(error.code);
        this.logProblem(error.code, "[push] relay refused pushes", { code: error.code, status: error.status });
        return;
      }
    }
  }

  private static logProblem(key: string, message: string, details: Record<string, unknown> = {}) {
    const now = Date.now();
    if (now - (problemLoggedAt.get(key) ?? 0) < PROBLEM_LOG_WINDOW_MS) return;
    problemLoggedAt.set(key, now);
    appLogger.warn(message, details);
  }
}

export { RetryablePushError };
