const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const EXPO_RECEIVER = "expo.modules.notifications.service.NotificationsService";
const RECEIVER = "chat.refract.messagenotifications.MessageNotificationsService";

/** Replace only Expo's dispatcher, keeping its notification actions and boot scheduling intact. */
function configureManifest(manifest) {
  manifest.$ = { ...manifest.$, "xmlns:tools": "http://schemas.android.com/tools" };
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow({ manifest });
  application.receiver = (application.receiver ?? []).filter(
    (receiver) => ![EXPO_RECEIVER, RECEIVER].includes(receiver.$?.["android:name"]),
  );
  application.receiver.push(
    { $: { "android:name": EXPO_RECEIVER, "tools:node": "remove" } },
    {
      $: { "android:name": RECEIVER, "android:enabled": "true", "android:exported": "false" },
      "intent-filter": [
        {
          $: { "android:priority": "-1" },
          action: [
            "expo.modules.notifications.NOTIFICATION_EVENT",
            "android.intent.action.BOOT_COMPLETED",
            "android.intent.action.REBOOT",
            "android.intent.action.QUICKBOOT_POWERON",
            "com.htc.intent.action.QUICKBOOT_POWERON",
            "android.intent.action.MY_PACKAGE_REPLACED",
          ].map((name) => ({ $: { "android:name": name } })),
        },
      ],
    },
  );
  return manifest;
}

module.exports = (config) =>
  withAndroidManifest(config, (config) => {
    configureManifest(config.modResults.manifest);
    return config;
  });
module.exports.configureManifest = configureManifest;
