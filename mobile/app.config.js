// https://docs.expo.dev/build-reference/variants/
// Yarn Classic's temporary node.cmd breaks IPC for Expo's fingerprint loader.
// Apply this whenever EAS/Expo loads the app, before it starts that subprocess.
if (process.platform === "win32") {
  const path = require("node:path");
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "Path";
  const nodeDirectory = path.dirname(process.execPath);
  const entries = (process.env[pathKey] ?? "").split(path.delimiter);
  process.env[pathKey] = [
    nodeDirectory,
    ...entries.filter((entry) => entry.toLowerCase() !== nodeDirectory.toLowerCase()),
  ].join(path.delimiter);
}

const IS_DEV = process.env.APP_VARIANT === "develop";

const BUNDLE_ID = IS_DEV ? "chat.refract.app.dev" : "chat.refract.app";

// Use CommonJS throughout: mixing require() with export default makes the
// Windows config loader fall back to Babel and fingerprint its compiler modules.
module.exports = ({ config }) => {
  return {
    ...config,
    name: IS_DEV ? "Refract.Chat (Dev)" : "Refract.Chat",
    // a release run sets package.json to its version; a local build is 1.0.0
    version: require("./package.json").version,
    extra: {
      eas: {
        projectId: "3fbb18f3-2cad-4b6a-8765-3676a8cf3c55",
        // the notification service extension (plugins/withPushServiceExtension.js), which EAS signs too
        build: {
          experimental: {
            ios: {
              appExtensions: [
                {
                  targetName: "RefractNotificationService",
                  bundleIdentifier: `${BUNDLE_ID}.NotificationService`,
                  entitlements: {
                    "keychain-access-groups": [`$(AppIdentifierPrefix)${BUNDLE_ID}.shared`],
                    "com.apple.developer.usernotifications.communication": true,
                  },
                },
              ],
            },
          },
        },
      },
    },
    ios: {
      ...config.ios,
      bundleIdentifier: BUNDLE_ID,
      // the keychain group the push extension shares with the app is prefixed with it
      ...(process.env.APPLE_TEAM_ID ? { appleTeamId: process.env.APPLE_TEAM_ID } : {}),
    },
    android: {
      ...config.android,
      package: BUNDLE_ID,
      googleServicesFile: process.env.GOOGLE_SERVICES_JSON || "./google-services.json",
    },

    updates: {
      url: "https://u.expo.dev/3fbb18f3-2cad-4b6a-8765-3676a8cf3c55",
      fallbackToCacheTimeout: 0,
    },

    // a hash of the native code, so an update only reaches builds that have what it calls
    runtimeVersion: {
      policy: "fingerprint",
    },

    developmentClient: {
      silentLaunch: true,
    },
  };
};
