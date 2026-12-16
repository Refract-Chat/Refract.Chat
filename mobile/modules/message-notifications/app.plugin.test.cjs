const assert = require("node:assert/strict");
const { test } = require("node:test");
const { configureManifest } = require("./app.plugin.js");

const expoReceiver = "expo.modules.notifications.service.NotificationsService";
const refractReceiver = "chat.refract.messagenotifications.MessageNotificationsService";

test("notification prebuild replaces only Expo's dispatcher and is idempotent", () => {
  const unrelated = { $: { "android:name": "chat.refract.OtherReceiver", "android:exported": "false" } };
  const manifest = {
    $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
    application: [
      {
        $: { "android:name": ".MainApplication" },
        receiver: [unrelated, { $: { "android:name": expoReceiver, "android:enabled": "true" } }],
      },
    ],
  };
  configureManifest(manifest);
  const once = structuredClone(manifest);
  configureManifest(manifest);
  assert.deepEqual(manifest, once);
  const receivers = manifest.application[0].receiver;
  assert.equal(receivers.length, 3);
  assert.deepEqual(receivers[0], unrelated);
  assert.deepEqual(
    receivers.find((receiver) => receiver.$["android:name"] === expoReceiver),
    {
      $: { "android:name": expoReceiver, "tools:node": "remove" },
    },
  );
  const receiver = receivers.find((receiver) => receiver.$["android:name"] === refractReceiver);
  assert.equal(receiver.$["android:exported"], "false");
  assert.equal(receiver.$["android:enabled"], "true");
  assert.equal(manifest.$["xmlns:tools"], "http://schemas.android.com/tools");
  assert.equal(manifest.$["xmlns:android"], "http://schemas.android.com/apk/res/android");
});

test("dispatcher replacement preserves Expo delivery and reboot/reschedule entry points", () => {
  const manifest = { application: [{ $: { "android:name": ".MainApplication" } }] };
  configureManifest(manifest);
  const receiver = manifest.application[0].receiver.find((item) => item.$["android:name"] === refractReceiver);
  assert.deepEqual(
    receiver["intent-filter"][0].action.map((action) => action.$["android:name"]),
    [
      "expo.modules.notifications.NOTIFICATION_EVENT",
      "android.intent.action.BOOT_COMPLETED",
      "android.intent.action.REBOOT",
      "android.intent.action.QUICKBOOT_POWERON",
      "com.htc.intent.action.QUICKBOOT_POWERON",
      "android.intent.action.MY_PACKAGE_REPLACED",
    ],
  );
});
