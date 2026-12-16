import { appLogger } from "../middleware/logging";

import UserService from "../services/user";
import { methodViews } from "../services/auth/methods";
import MediaService from "../services/media";
import ProfileService from "../services/profile";
import BadgeService from "../services/badge";
import SocketController from "./socket";
import SocketService from "../services/socket";
import {
  COLOR_THEMES,
  MAX_COLOR_CSS_LENGTH,
  MAX_EMOJI_PACK_PREFERENCES,
  MAX_EMOJI_USAGE_ENTRIES,
  MAX_EMOJI_USAGE_KEY_LENGTH,
  MAX_ENTRANCE_SOUNDS,
  isHotkeyBindings,
  MAX_PINNED_REACTIONS,
  MAX_STATUS_EMOJI_LENGTH,
  MAX_STATUS_MESSAGE_LENGTH,
  SPELLCHECK_LANGUAGES,
  PUSH_IDLE_MINUTE_CHOICES,
  PUSH_PREVIEW_CHOICES,
  PUSH_SERVER_MESSAGE_CHOICES,
  MediaType,
  SocketEventType,
  USER_STATUSES,
  USERNAME_PATTERN,
  type IUserOwn,
} from "@refract-chat/sdk";
import AutoBadgeService from "../services/autoBadge";
import FederationEvents from "../federation/events";
import FederationShadows from "../federation/shadows";
import redisStorage from "../redis/redis";

import { sendSuccess, sendError } from "../lib/responseHelper";
import {
  IGetCurrentUserResponse,
  ISearchUsersResponse,
  IUpdateUserResponse,
  IDeleteUserResponse,
  IUpdateUserStatusResponse,
  IUpdateUserPreferencesResponse,
  IUserProfileResponse,
  IUserProfileUpdatedEvent,
  IOwnBadgesResponse,
  IOwnBadgeResponse,
} from "@refract-chat/sdk";

export default class UserController {
  // get current user info
  static getCurrentUser = async (request, response, next) => {
    try {
      // the auth middleware already loaded this user in its private form
      const privateUser: IUserOwn | null = request.user ?? null;

      if (!privateUser) {
        appLogger.error("Failed to transform user to private view", { userId: request.user!.id });
        return sendError(response, "internal_server_error", undefined, 404);
      }

      appLogger.debug("Fetched current user info", { userId: privateUser.id });

      return sendSuccess<IGetCurrentUserResponse>(response, {
        user: privateUser,
        methods: methodViews(request.methods),
      });
    } catch (error) {
      next(error);
    }
  };

  // search for users by username
  static searchUsers = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const searchQuery = request.query.q;

      if (typeof searchQuery !== "string" || searchQuery.trim().length === 0) {
        return sendError(response, "search_query_required");
      }
      if (searchQuery.length > 100)
        return sendError(response, "invalid_parameters", "Search using at most 100 characters.");

      const users = await UserService.searchUsers(searchQuery.trim(), userId);

      appLogger.debug("Search users with query", searchQuery, "found", users.length, "results");

      return sendSuccess<ISearchUsersResponse>(response, { users });
    } catch (error) {
      next(error);
    }
  };

  // someone's whole profile: bio, colours, CSS, badges, and what you have in common
  static getFullProfile = async (request, response, next) => {
    try {
      // resolved from the GUID in the path by resolveUserGuid
      const userId = Number(request.params.userId);

      await FederationShadows.refreshProfile(userId);
      const profile = await ProfileService.getProfile(request.user!.id, userId);
      if (!profile) return sendError(response, "user_not_found", undefined, 404);

      return sendSuccess<IUserProfileResponse>(response, { profile });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Update the current user's profile: username, display name, pronouns,
   * bio, picture shape, colours, custom CSS and pictures.
   *
   * Everything is checked before anything is saved, so a bad field leaves the
   * whole profile as it was.
   */
  static updateUserProfile = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const body = request.body ?? {};
      const { username, icon, banner } = body;

      const currentUser = await UserService.getMediaRefs(userId);
      if (!currentUser) {
        return sendError(response, "invalid_user_id");
      }

      let usernameChange: string | undefined;
      if (username !== undefined) {
        if (typeof username !== "string" || username.trim().length === 0) {
          return sendError(response, "username_required");
        }
        usernameChange = username.trim();
        // at most 32 letters, numbers, underscores, dots and dashes; never `@`, which
        // only appears in the addresses of people on other instances
        if (!USERNAME_PATTERN.test(usernameChange)) {
          return sendError(
            response,
            "invalid_parameters",
            "Use at most 32 characters with only letters, numbers, underscores, dots, and dashes.",
          );
        }
        if (await UserService.isUsernameTaken(usernameChange, userId)) {
          return sendError(response, "username_taken", undefined, 409);
        }
      }

      const profileChanges = await ProfileService.validate(body);

      // pictures: pending uploads of the right type, owned by this user
      const mediaUpdate: { icon?: number | null; banner?: number | null; background?: number | null } = {};
      const pictures = [
        ["icon", MediaType.USER_ICON],
        ["banner", MediaType.USER_BANNER],
        ["background", MediaType.USER_BACKGROUND],
      ] as const;
      for (const [field, mediaType] of pictures) {
        const value = body[field];
        if (value === undefined) continue;
        if (value === null) {
          mediaUpdate[field] = null;
          continue;
        }
        const mediaId = Number.parseInt(String(value), 10);
        if (Number.isNaN(mediaId) || mediaId <= 0) {
          return sendError(response, "invalid_parameters", `invalid ${field} media id`);
        }
        const media = await MediaService.getOwnedMediaById(mediaId, userId, mediaType, "pending");
        if (!media) {
          return sendError(response, "invalid_parameters", `invalid ${field} media`);
        }
        mediaUpdate[field] = media.id;
      }

      const hasProfileChanges = ProfileService.hasChanges(profileChanges);
      const hasMediaChanges = Object.keys(mediaUpdate).length > 0;
      if (usernameChange === undefined && !hasProfileChanges && !hasMediaChanges) {
        return sendError(response, "invalid_parameters", "no fields to update");
      }

      if (usernameChange !== undefined) await UserService.updateUser(userId, { username: usernameChange });
      if (hasProfileChanges) await ProfileService.apply(userId, profileChanges);
      if (hasMediaChanges) await UserService.updateUserMedia(userId, mediaUpdate);

      const updated = await UserService.getById(userId);

      // Update Redis cache with full user object
      await redisStorage.userLive.setUserLive(userId, UserService.transformToStandard(updated)!);

      // broadcast user update to self
      await SocketService.emitToUser(userId, SocketEventType.USER_UPDATE, {
        user: updated,
      });

      // broadcast status update to subscribers (only if status fields changed)
      if (username !== undefined || icon !== undefined || banner !== undefined) {
        const statusUpdate = UserService.extractStatusUpdate(userId, updated);
        await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_STATUS, statusUpdate);
      }

      // everyone who might be showing them: the public details to redraw names
      // and pictures with, and a cue to fetch an open profile again
      const profileEvent: IUserProfileUpdatedEvent = { userId, user: UserService.publicFields(updated) };
      await SocketService.emitToUser(userId, SocketEventType.USER_PROFILE_UPDATED, profileEvent);
      await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_PROFILE_UPDATED, profileEvent);
      // and instances elsewhere holding a copy of them
      await FederationEvents.userUpdated(userId);

      // a new picture shape or filled-in profile can earn a badge
      AutoBadgeService.profileChanged(userId);

      return sendSuccess<IUpdateUserResponse>(response, { user: updated as any });
    } catch (error) {
      next(error);
    }
  };

  // Persist the cosmetic unlock without receiving the joke application's fields.
  static unlockTurbo = async (request, response, next) => {
    try {
      const body = request.body ?? {};
      if (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length > 0) {
        return sendError(response, "invalid_parameters", "Turbo does not accept payment details or application text.");
      }
      const userId = request.user!.id;
      const user = await UserService.unlockTurbo(userId);
      if (!user) return sendError(response, "user_not_found", undefined, 404);

      const standard = UserService.transformToStandard(user)!;
      await redisStorage.userLive.setUserLive(userId, standard);
      await SocketService.emitToUser(userId, SocketEventType.USER_UPDATE, { user });
      const profileEvent: IUserProfileUpdatedEvent = { userId, user: UserService.publicFields(user) };
      await SocketService.emitToUser(userId, SocketEventType.USER_PROFILE_UPDATED, profileEvent);
      await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_PROFILE_UPDATED, profileEvent);
      await FederationEvents.userUpdated(userId);

      return sendSuccess<IUpdateUserResponse>(response, { user });
    } catch (error) {
      next(error);
    }
  };

  static disableTurbo = async (request, response, next) => {
    try {
      const body = request.body ?? {};
      if (typeof body !== "object" || Array.isArray(body) || Object.keys(body).length > 0) {
        return sendError(response, "invalid_parameters", "Disabling Turbo does not accept parameters.");
      }
      const userId = request.user!.id;
      const user = await UserService.disableTurbo(userId);
      if (!user) return sendError(response, "user_not_found", undefined, 404);

      const standard = UserService.transformToStandard(user)!;
      await redisStorage.userLive.setUserLive(userId, standard);
      await SocketService.emitToUser(userId, SocketEventType.USER_UPDATE, { user });
      const profileEvent: IUserProfileUpdatedEvent = { userId, user: UserService.publicFields(user) };
      await SocketService.emitToUser(userId, SocketEventType.USER_PROFILE_UPDATED, profileEvent);
      await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_PROFILE_UPDATED, profileEvent);
      await FederationEvents.userUpdated(userId);

      return sendSuccess<IUpdateUserResponse>(response, { user });
    } catch (error) {
      next(error);
    }
  };

  // every badge the current user holds, hidden ones included
  static listOwnBadges = async (request, response, next) => {
    try {
      return sendSuccess<IOwnBadgesResponse>(response, { badges: await BadgeService.listOwn(request.user!.id) });
    } catch (error) {
      next(error);
    }
  };

  // the "badge unlocked" popup was shown for these badges
  static markBadgesSeen = async (request, response, next) => {
    try {
      const badgeIds = request.body?.badgeIds;
      if (
        !Array.isArray(badgeIds) ||
        // a popup queue is a handful; this only bounds the query
        badgeIds.length > 500 ||
        badgeIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
      ) {
        return sendError(response, "invalid_parameters", "Say which badges were shown.");
      }
      await BadgeService.markSeen(request.user!.id, badgeIds);
      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };

  // show or hide one of your badges
  static setBadgeHidden = async (request, response, next) => {
    try {
      const badgeId = Number.parseInt(request.params.badgeId, 10);
      const hidden = request.body?.hidden;
      if (!Number.isSafeInteger(badgeId) || badgeId <= 0 || typeof hidden !== "boolean") {
        return sendError(response, "invalid_parameters", "Say which badge, and whether to hide it.");
      }
      const badge = await BadgeService.setHidden(request.user!.id, badgeId, hidden);
      if (!badge) return sendError(response, "not_found", "You don't have that badge.", 404);
      return sendSuccess<IOwnBadgeResponse>(response, { badge });
    } catch (error) {
      next(error);
    }
  };

  // delete current user account
  // an email sign-in confirms the deletion with its password; the outcome reports any voice removal still pending
  static deleteUserAccount = async (request, response, next) => {
    try {
      const outcome = await UserService.deleteOwnAccount(request.user.id, request.body?.currentPassword);
      return sendSuccess<IDeleteUserResponse>(response, { ...outcome });
    } catch (error) {
      next(error);
    }
  };

  // update current user active status
  static updateUserStatus = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const { activeStatus, statusMessage, statusEmoji } = request.body;

      if (activeStatus !== undefined && !USER_STATUSES.includes(activeStatus)) {
        return sendError(response, "invalid_parameters", `activeStatus must be one of ${USER_STATUSES.join(", ")}`);
      }
      // null clears; the columns hold no more than these
      if (
        statusMessage !== undefined &&
        statusMessage !== null &&
        (typeof statusMessage !== "string" || statusMessage.length > MAX_STATUS_MESSAGE_LENGTH)
      ) {
        return sendError(
          response,
          "invalid_parameters",
          `statusMessage must be text of at most ${MAX_STATUS_MESSAGE_LENGTH} characters`,
        );
      }
      if (
        statusEmoji !== undefined &&
        statusEmoji !== null &&
        (typeof statusEmoji !== "string" || statusEmoji.length > MAX_STATUS_EMOJI_LENGTH)
      ) {
        return sendError(response, "invalid_parameters", "statusEmoji must be a single emoji");
      }

      const updates: any = {};
      if (activeStatus) {
        updates.activeStatus = activeStatus;
        // kept for the next time they connect; online is what connecting means anyway
        updates.chosenStatus = activeStatus === "online" ? null : activeStatus;
      }
      if (statusMessage !== undefined) updates.statusMessage = statusMessage;
      if (statusEmoji !== undefined) updates.statusEmoji = statusEmoji;

      if (Object.keys(updates).length === 0) {
        return sendError(response, "invalid_user_id");
      }

      // update database
      const updated = await UserService.updateUser(userId, updates);
      if (!updated) {
        return sendError(response, "user_not_found", undefined, 404);
      }

      // Update Redis cache with full user object
      await redisStorage.userLive.setUserLive(userId, updated);

      // broadcast to friends, server members, and dm members
      const statusUpdate = UserService.extractStatusUpdate(userId, updated);
      await SocketService.emitToUser(userId, SocketEventType.USER_STATUS, statusUpdate);
      await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_STATUS, statusUpdate);
      // the status message is part of what other instances show; online/idle is not shared
      if (statusMessage !== undefined) await FederationEvents.userUpdated(userId);

      return sendSuccess<IUpdateUserStatusResponse>(response, {
        userId,
        activeStatus: updated.activeStatus,
        mobilePlatform: updated.mobilePlatform ?? null,
        statusMessage: updated.statusMessage,
        statusEmoji: updated.statusEmoji,
        message: "status updated and broadcast to friends, server members, and dm members",
      });
    } catch (error) {
      next(error);
    }
  };

  // update current user preferences
  static updateUserPreferences = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const { preferences } = request.body;

      if (!preferences || typeof preferences !== "object" || Array.isArray(preferences)) {
        return sendError(response, "invalid_preferences");
      }

      if (
        preferences.calendarRemindersEnabled !== undefined &&
        typeof preferences.calendarRemindersEnabled !== "boolean"
      ) {
        return sendError(response, "invalid_preferences", "Calendar reminders must be true or false.");
      }
      if (
        preferences.calendarReminderMinutes !== undefined &&
        (!Number.isSafeInteger(preferences.calendarReminderMinutes) ||
          preferences.calendarReminderMinutes < 1 ||
          preferences.calendarReminderMinutes > 10080)
      ) {
        return sendError(
          response,
          "invalid_preferences",
          "Calendar reminder time must be a whole number from 1 to 10080 minutes.",
        );
      }

      if (preferences.reduceTransparency !== undefined && typeof preferences.reduceTransparency !== "boolean") {
        return sendError(response, "invalid_preferences", "Reduce transparency must be a boolean.");
      }

      if (preferences.alwaysShowNsfwChannels !== undefined && typeof preferences.alwaysShowNsfwChannels !== "boolean") {
        return sendError(response, "invalid_preferences", "Always show 18+ channels must be true or false.");
      }

      const { glassTransparency } = preferences;
      if (
        glassTransparency !== undefined &&
        (typeof glassTransparency !== "number" ||
          !Number.isFinite(glassTransparency) ||
          glassTransparency < 0 ||
          glassTransparency > 100)
      ) {
        return sendError(response, "invalid_preferences", "Glass transparency must be a number from 0 to 100.");
      }

      // only the length is checked: the CSS is applied in its author's own clients, which keep
      // just the colour declarations
      if (
        preferences.colorCss !== undefined &&
        (typeof preferences.colorCss !== "string" || preferences.colorCss.length > MAX_COLOR_CSS_LENGTH)
      ) {
        return sendError(
          response,
          "invalid_preferences",
          `Colour CSS must be text of at most ${MAX_COLOR_CSS_LENGTH} characters.`,
        );
      }

      // a hidden theme is not refused before it has been found: finding it is a game, not a permission
      if (
        preferences.colorTheme !== undefined &&
        !(COLOR_THEMES as readonly unknown[]).includes(preferences.colorTheme)
      ) {
        return sendError(response, "invalid_preferences", `Colour theme must be one of ${COLOR_THEMES.join(", ")}.`);
      }
      if (preferences.colorThemesUnlocked !== undefined && typeof preferences.colorThemesUnlocked !== "boolean") {
        return sendError(response, "invalid_preferences", "Unlocked colour themes must be a boolean.");
      }

      const favouriteServerIds = preferences.pinnedServerIds;
      if (
        favouriteServerIds !== undefined &&
        (!Array.isArray(favouriteServerIds) ||
          favouriteServerIds.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
          new Set(favouriteServerIds).size !== favouriteServerIds.length)
      ) {
        return sendError(response, "invalid_preferences", "Favourite servers must be a list of unique server IDs.");
      }

      // only shapes are checked: the picker skips a pack that has since been deleted, and the
      // standard set's id is deliberately not a slug, so ids are bounded rather than matched
      const isEmojiPackId = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 64;
      const { emojiPackOrder, emojiPackExpanded } = preferences;
      if (
        emojiPackOrder !== undefined &&
        (!Array.isArray(emojiPackOrder) ||
          emojiPackOrder.length > MAX_EMOJI_PACK_PREFERENCES ||
          !emojiPackOrder.every(isEmojiPackId) ||
          new Set(emojiPackOrder).size !== emojiPackOrder.length)
      ) {
        return sendError(response, "invalid_preferences", "Emoji pack order must be a list of unique pack IDs.");
      }
      if (emojiPackExpanded !== undefined) {
        const entries =
          emojiPackExpanded && typeof emojiPackExpanded === "object" && !Array.isArray(emojiPackExpanded)
            ? Object.entries<unknown>(emojiPackExpanded)
            : null;
        if (
          !entries ||
          entries.length > MAX_EMOJI_PACK_PREFERENCES ||
          entries.some(([id, open]) => !isEmojiPackId(id) || typeof open !== "boolean")
        ) {
          return sendError(response, "invalid_preferences", "Expanded emoji packs must map pack IDs to true or false.");
        }
      }

      if (preferences.emojiUsage !== undefined) {
        const usage = preferences.emojiUsage;
        const entries =
          usage && typeof usage === "object" && !Array.isArray(usage) ? Object.entries<unknown>(usage) : null;
        const isCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
        // only shapes are checked: a custom emoji since deleted, or from a pack since turned
        // off, is simply skipped when the quick reactions are drawn
        if (
          !entries ||
          entries.length > MAX_EMOJI_USAGE_ENTRIES ||
          entries.some(
            ([key, entry]) =>
              key.length === 0 ||
              key.length > MAX_EMOJI_USAGE_KEY_LENGTH ||
              !entry ||
              typeof entry !== "object" ||
              !isCount((entry as { count?: unknown }).count) ||
              !isCount((entry as { lastUsedAt?: unknown }).lastUsedAt),
          )
        ) {
          return sendError(response, "invalid_preferences", "Emoji usage must map emoji to use counts and times.");
        }
      }

      // keyed as the usage tally is; one since deleted or turned off is skipped when drawn
      const { pinnedReactions } = preferences;
      if (
        pinnedReactions !== undefined &&
        (!Array.isArray(pinnedReactions) ||
          pinnedReactions.length > MAX_PINNED_REACTIONS ||
          pinnedReactions.some(
            (key) => typeof key !== "string" || key.length === 0 || key.length > MAX_EMOJI_USAGE_KEY_LENGTH,
          ) ||
          new Set(pinnedReactions).size !== pinnedReactions.length)
      ) {
        return sendError(
          response,
          "invalid_preferences",
          `Pinned reactions must be a list of at most ${MAX_PINNED_REACTIONS} different emoji.`,
        );
      }

      if (preferences.spellcheck !== undefined && typeof preferences.spellcheck !== "boolean") {
        return sendError(response, "invalid_preferences", "Spellcheck must be a boolean.");
      }
      if (
        preferences.spellcheckLanguage !== undefined &&
        !(SPELLCHECK_LANGUAGES as readonly unknown[]).includes(preferences.spellcheckLanguage)
      ) {
        return sendError(
          response,
          "invalid_preferences",
          `Spellcheck language must be one of ${SPELLCHECK_LANGUAGES.join(", ")}.`,
        );
      }

      // the desktop app's hotkeys: only the controls it has, each with a key or mouse button
      if (preferences.hotkeys !== undefined && !isHotkeyBindings(preferences.hotkeys)) {
        return sendError(response, "invalid_preferences", "Hotkeys must map call controls to a key or mouse button.");
      }

      if (preferences.entranceSounds !== undefined) {
        const sounds = preferences.entranceSounds;
        const entries =
          sounds && typeof sounds === "object" && !Array.isArray(sounds) ? Object.entries<unknown>(sounds) : null;
        // only shapes are checked: the sound is looked up in the call's server when it plays, so a
        // sound since deleted, or from a server since left, simply plays nothing
        if (
          !entries ||
          entries.length > MAX_ENTRANCE_SOUNDS ||
          entries.some(
            ([serverId, soundId]) =>
              !/^[1-9][0-9]{0,15}$/.test(serverId) ||
              typeof soundId !== "number" ||
              !Number.isSafeInteger(soundId) ||
              soundId <= 0,
          )
        ) {
          return sendError(response, "invalid_preferences", "Entrance sounds must map server IDs to sound IDs.");
        }
      }

      // the backend reads these to decide who is pushed to, so a stray value must not get in
      for (const key of [
        "pushEnabled",
        "pushDirectMessages",
        "pushCalls",
        "pushRingAllDevices",
        "pushDuringDnd",
      ] as const) {
        if (preferences[key] !== undefined && typeof preferences[key] !== "boolean") {
          return sendError(response, "invalid_preferences", "Push notification switches must be true or false.");
        }
      }
      const pushChoices = [
        ["pushServerMessages", PUSH_SERVER_MESSAGE_CHOICES, "Server messages pushed"],
        ["pushAfterIdleMinutes", PUSH_IDLE_MINUTE_CHOICES, "Minutes idle before pushing"],
        ["pushPreview", PUSH_PREVIEW_CHOICES, "Push previews"],
      ] as const;
      for (const [key, choices, label] of pushChoices) {
        if (preferences[key] !== undefined && !(choices as readonly unknown[]).includes(preferences[key])) {
          return sendError(response, "invalid_preferences", `${label} must be one of ${choices.join(", ")}.`);
        }
      }

      const stringPrefs = JSON.stringify(preferences);
      const updates: any = { preferences: stringPrefs };

      const updated = await UserService.updateUser(userId, updates);
      if (!updated) {
        return sendError(response, "user_not_found", undefined, 404);
      }

      // process to IUserOwn
      const user = await UserService.getById(userId);
      const userOwn = UserService.transformToPrivate(user);

      if (!userOwn) {
        return sendError(response, "internal_server_error", undefined, 500);
      }

      // broadcast preference update to user
      await SocketService.emitToUser(userId, SocketEventType.USER_UPDATE, {
        user: userOwn,
      });

      return sendSuccess<IUpdateUserPreferencesResponse>(response, {
        preferences: userOwn.preferences || null,
      });
    } catch (error) {
      next(error);
    }
  };
}
