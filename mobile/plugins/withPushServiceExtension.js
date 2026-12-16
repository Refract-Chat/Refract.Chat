const fs = require("fs");
const path = require("path");
const { withDangerousMod, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require("expo/config-plugins");

/**
 * Adds the iOS notification service extension that opens Refract's encrypted
 * pushes (ios-extensions/NotificationService), and the keychain group it
 * shares with the app so it can read the push secret.
 *
 * The group is the first in the app's keychain-access-groups, so it is where
 * expo-secure-store files items by default, the push secret included. EAS
 * provisions the extension from `extra.eas.build.experimental.ios.appExtensions`
 * in app.config.js, which must name the same target and bundle id.
 */
const TARGET = "RefractNotificationService";
const SOURCES = path.join(__dirname, "..", "ios-extensions", "NotificationService");
const FILES = ["NotificationService.swift", "Info.plist"];

const extensionBundleId = (config) => `${config.ios.bundleIdentifier}.NotificationService`;
const keychainGroup = (config) => `$(AppIdentifierPrefix)${config.ios.bundleIdentifier}.shared`;

function entitlements(group) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>com.apple.developer.usernotifications.communication</key>
	<true/>
	<key>keychain-access-groups</key>
	<array>
		<string>${group}</string>
	</array>
</dict>
</plist>
`;
}

const withAppKeychainGroup = (config) =>
  withEntitlementsPlist(config, (config) => {
    const group = keychainGroup(config);
    const groups = config.modResults["keychain-access-groups"] ?? [];
    config.modResults["keychain-access-groups"] = [group, ...groups.filter((entry) => entry !== group)];
    config.modResults["com.apple.developer.usernotifications.communication"] = true;
    return config;
  });

const withCommunicationIntents = (config) =>
  withInfoPlist(config, (config) => {
    config.modResults.NSUserActivityTypes = [
      ...new Set([...(config.modResults.NSUserActivityTypes ?? []), "INSendMessageIntent"]),
    ];
    return config;
  });

const withExtensionFiles = (config) =>
  withDangerousMod(config, [
    "ios",
    (config) => {
      const directory = path.join(config.modRequest.platformProjectRoot, TARGET);
      fs.mkdirSync(directory, { recursive: true });
      fs.copyFileSync(
        path.join(SOURCES, "NotificationService.swift"),
        path.join(directory, "NotificationService.swift"),
      );
      // App Store requires an extension's version to match its app's, which Expo writes as these same literals
      const info = fs
        .readFileSync(path.join(SOURCES, "Info.plist"), "utf8")
        .replace("$(MARKETING_VERSION)", config.version ?? "1.0.0")
        .replace("$(CURRENT_PROJECT_VERSION)", config.ios?.buildNumber ?? "1");
      fs.writeFileSync(path.join(directory, "Info.plist"), info);
      fs.writeFileSync(path.join(directory, `${TARGET}.entitlements`), entitlements(keychainGroup(config)));
      return config;
    },
  ]);

/** A setting as the app's own target has it, so the extension builds for the same iOS. */
function appSetting(project, name) {
  const configurations = project.pbxXCBuildConfigurationSection();
  for (const key of Object.keys(configurations)) {
    const settings = configurations[key].buildSettings;
    if (settings?.[name] && settings.PRODUCT_NAME !== `"${TARGET}"` && settings.PRODUCT_BUNDLE_IDENTIFIER)
      return settings[name];
  }
  return undefined;
}

const withExtensionTarget = (config) =>
  withXcodeProject(config, (config) => {
    const project = config.modResults;
    if (project.pbxTargetByName(TARGET)) return config;

    // the xcode library expects these sections when it links the new target to the app
    const objects = project.hash.project.objects;
    objects.PBXTargetDependency = objects.PBXTargetDependency || {};
    objects.PBXContainerItemProxy = objects.PBXContainerItemProxy || {};

    const group = project.addPbxGroup([...FILES, `${TARGET}.entitlements`], TARGET, TARGET);
    const mainGroup = project.getFirstProject().firstProject.mainGroup;
    project.addToPbxGroup(group.uuid, mainGroup);

    const target = project.addTarget(TARGET, "app_extension", TARGET, extensionBundleId(config));
    project.addBuildPhase(["NotificationService.swift"], "PBXSourcesBuildPhase", "Sources", target.uuid);
    project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
    project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

    const teamId = config.ios?.appleTeamId || process.env.APPLE_TEAM_ID;
    const settings = {
      INFOPLIST_FILE: `${TARGET}/Info.plist`,
      CODE_SIGN_ENTITLEMENTS: `${TARGET}/${TARGET}.entitlements`,
      CODE_SIGN_STYLE: "Automatic",
      SWIFT_VERSION: "5.0",
      TARGETED_DEVICE_FAMILY: '"1,2"',
      IPHONEOS_DEPLOYMENT_TARGET: appSetting(project, "IPHONEOS_DEPLOYMENT_TARGET") ?? "15.1",
      ...(teamId ? { DEVELOPMENT_TEAM: teamId } : {}),
    };
    const configurations = project.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configurations)) {
      const buildSettings = configurations[key].buildSettings;
      if (buildSettings?.PRODUCT_NAME === `"${TARGET}"`) Object.assign(buildSettings, settings);
    }
    return config;
  });

module.exports = (config) =>
  withExtensionTarget(withExtensionFiles(withCommunicationIntents(withAppKeychainGroup(config))));
