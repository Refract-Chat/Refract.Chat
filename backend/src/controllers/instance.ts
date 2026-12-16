import { IInstanceDetailsResponse } from "@refract-chat/sdk";

import ConfigLibrary from "../lib/config";
import InstanceSettingsService from "../services/instanceSettings";
import { gifProviders } from "../services/gif";
import { appLogger } from "../middleware/logging";
import { sendSuccess, sendError } from "../lib/responseHelper";
import FederationPolicy from "../federation/policy";

import { BASE_DOMAIN, LIVEKIT_PUBLIC_URL, isDevelopment } from "../lib/const";

export default class InstanceController {
  static getLocalDetails = async (request, response, next) => {
    try {
      if (!BASE_DOMAIN || !LIVEKIT_PUBLIC_URL) {
        appLogger.error("Missing BASE_DOMAIN or LIVEKIT_PUBLIC_URL environment variables");
        return sendError(response, "internal_server_error", "Instance is not properly configured", 500);
      }

      const authConfig = ConfigLibrary.getAuthConfig();
      const authMethods = ConfigLibrary.getEnabledAuthMethods();
      const serverConfig = ConfigLibrary.getServerConfig();
      const uploads = ConfigLibrary.getUploadConfig();
      const { gifs, settings } = await InstanceSettingsService.getEffective();
      const offeredGifProviders = gifProviders(gifs);

      const instanceDetails = {
        baseUrl: BASE_DOMAIN,
        livekitServerUrl: LIVEKIT_PUBLIC_URL,

        registrationPolicy: authConfig.registrationPolicy,
        adminApprovalRequired: authConfig.adminApprovalRequired,

        authMethods,
        usersCanCreateServers: serverConfig?.usersCanCreateServers ?? true,

        // published so clients can validate a file before spending an upload
        // round trip on it, and so the ui can name the real limits
        uploads: {
          ...uploads,
          maxFileSizeBytes: settings.uploads.maxFileSizeMb * 1024 * 1024,
          soundboard: {
            ...ConfigLibrary.getSoundboardConfig(),
            maxFileSizeBytes: Math.min(
              ConfigLibrary.getSoundboardConfig().maxFileSizeBytes,
              settings.uploads.maxFileSizeMb * 1024 * 1024,
            ),
          },
        },

        // lets the composer hide `/buzz` where the instance has turned it off,
        // and name the real cooldown instead of assuming a minute
        buzz: ConfigLibrary.getBuzzConfig(),

        // lets the composer hide its GIF button on an instance with no key, and
        // offer each provider that has one. the keys themselves never leave the server
        gifs: {
          enabled: gifs.enabled,
          provider: offeredGifProviders[0] ?? null,
          providers: offeredGifProviders,
          // reported even when gifgooder is off, as messages already sent still show its GIFs
          origins: gifs.gifgooderOrigin ? { gifgooder: gifs.gifgooderOrigin } : {},
        },
        developerMode: isDevelopment(),

        // clients only request call activities when the instance supports their API
        activities: true,
        // people elsewhere can be reached by address (user@instance)
        federation: FederationPolicy.isEnabled(),

        // lets the profile editor check pictures and CSS before uploading them
        profiles: InstanceSettingsService.profileLimitsFrom(settings),

        // lets a call keep its streams under the bitrates the admins allow
        streaming: InstanceSettingsService.streamingLimitsFrom(settings),

        // the apps link here, so people using a modified instance are offered its source (AGPL)
        sourceCodeUrl: ConfigLibrary.getSourceCodeUrl(),
      };

      appLogger.debug("local instance details requested");

      // Settings changes must not be served from an old browser/proxy cache.
      response.set("Cache-Control", "no-store");

      return sendSuccess<IInstanceDetailsResponse>(response, {
        instanceDetails,
      });
    } catch (error) {
      appLogger.error("failed to get local instance details", error);
      return next(error);
    }
  };
}
