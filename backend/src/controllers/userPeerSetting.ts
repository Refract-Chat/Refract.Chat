import UserPeerSettingService from "../services/userPeerSetting";
import SocketService from "../services/socket";
import UserService from "../services/user";
import FederationEvents from "../federation/events";

import { sendSuccess, sendError } from "../lib/responseHelper";
import { IPeerSettingsResponse, IPeerSettingResponse, SocketEventType } from "@refract-chat/sdk";

export default class UserPeerSettingController {
  /** every per-user setting the current user holds */
  static list = async (request, response, next) => {
    try {
      const settings = await UserPeerSettingService.listForUser(request.user.id);

      return sendSuccess<IPeerSettingsResponse>(response, { peerSettings: settings });
    } catch (error) {
      next(error);
    }
  };

  /** change some of the settings held about one peer */
  static update = async (request, response, next) => {
    try {
      const userId = request.user.id;
      const peerId = parseInt(request.params.peerId);

      if (isNaN(peerId)) {
        return sendError(response, "invalid_parameters", "invalid peer id");
      }

      const { maskedStatus, isMuted, soundboardMuted, volumePercent, mobileVolumePercent, note, tags } =
        request.body ?? {};

      if (
        maskedStatus === undefined &&
        isMuted === undefined &&
        soundboardMuted === undefined &&
        volumePercent === undefined &&
        mobileVolumePercent === undefined &&
        note === undefined &&
        tags === undefined
      ) {
        return sendError(response, "invalid_parameters", "nothing to update");
      }

      const setting = await UserPeerSettingService.update(userId, peerId, {
        maskedStatus,
        isMuted,
        soundboardMuted,
        volumePercent,
        mobileVolumePercent,
        note,
        tags,
      });

      // the user's other devices need to agree about this
      await SocketService.emitToUser(userId, SocketEventType.PEER_SETTING_UPDATED, { peerSetting: setting });

      // A mask changes what the peer is allowed to see, so push them the status
      // they should now be showing rather than leaving it until their next
      // reload. Only the status changed, so only the peer needs telling.
      if (maskedStatus !== undefined) {
        try {
          const self = await UserService.getUserWithStandardFields(userId);
          if (self) {
            const statusUpdate = UserService.extractStatusUpdate(userId, self);

            await SocketService.emitToUser(peerId, SocketEventType.USER_STATUS, {
              ...statusUpdate,
              ...(setting.maskedStatus
                ? { activeStatus: setting.maskedStatus, mobilePlatform: null, statusMessage: null, statusEmoji: null }
                : {}),
            });
          }
        } catch (error) {
          // the peer will pick the change up on their next load
          console.error("failed to push masked status to peer:", error);
        }
        // a peer elsewhere hears it through their own instance
        await FederationEvents.presenceBetween(userId, peerId);
      }

      return sendSuccess<IPeerSettingResponse>(response, { peerSetting: setting });
    } catch (error: any) {
      if (error?.message === "user not found") {
        return sendError(response, "user_not_found", undefined, 404);
      }
      if (
        error?.message?.startsWith("invalid maskedStatus") ||
        error?.message?.startsWith("volumePercent must be") ||
        error?.message?.startsWith("mobileVolumePercent must be") ||
        error?.message === "cannot set peer settings for yourself"
      ) {
        return sendError(response, "invalid_parameters", error.message);
      }

      next(error);
    }
  };

  /** restore every setting about this peer to its default */
  static clear = async (request, response, next) => {
    try {
      const userId = request.user.id;
      const peerId = parseInt(request.params.peerId);

      if (isNaN(peerId)) {
        return sendError(response, "invalid_parameters", "invalid peer id");
      }

      await UserPeerSettingService.clear(userId, peerId);

      const cleared = {
        peerId,
        maskedStatus: null,
        isMuted: false,
        soundboardMuted: false,
        volumePercent: null,
        mobileVolumePercent: null,
        note: null,
        tags: [],
      };

      await SocketService.emitToUser(userId, SocketEventType.PEER_SETTING_UPDATED, { peerSetting: cleared });

      return sendSuccess<IPeerSettingResponse>(response, { peerSetting: cleared });
    } catch (error) {
      next(error);
    }
  };
}
