import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const withPushServiceExtension = require("../plugins/withPushServiceExtension.js");
const appConfig = require("../app.config.js");
const plist = require("@expo/plist").default;
const capability = "com.apple.developer.usernotifications.communication";

function config() {
  return withPushServiceExtension({
    name: "PushTest",
    slug: "push-test",
    version: "2.3.4",
    ios: { bundleIdentifier: "chat.refract.test", buildNumber: "19" },
  });
}

async function runMod(value, name, modResults, directory = tmpdir()) {
  return value.mods.ios[name]({
    ...value,
    modResults,
    modRequest: { projectRoot: directory, platformProjectRoot: directory, platform: "ios", modName: name },
  });
}

test("communication capability and intent registration retain existing app settings and are idempotent", async () => {
  const value = config();
  const shared = "$(AppIdentifierPrefix)chat.refract.test.shared";
  let entitlements = await runMod(value, "entitlements", {
    "keychain-access-groups": ["existing", shared],
    "aps-environment": "development",
  });
  entitlements = await runMod(value, "entitlements", entitlements.modResults);
  assert.deepEqual(entitlements.modResults, {
    "keychain-access-groups": [shared, "existing"],
    "aps-environment": "development",
    [capability]: true,
  });
  let info = await runMod(value, "infoPlist", { NSUserActivityTypes: ["ExistingIntent"], Existing: true });
  info = await runMod(value, "infoPlist", info.modResults);
  assert.deepEqual(info.modResults, {
    NSUserActivityTypes: ["ExistingIntent", "INSendMessageIntent"],
    Existing: true,
  });
});

test("generated extension declares communication support and matches app versions on repeated prebuilds", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "refract-push-extension-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const value = config();
  await runMod(value, "dangerous", {}, directory);
  await runMod(value, "dangerous", {}, directory);
  const extension = path.join(directory, "RefractNotificationService");
  const info = plist.parse(await readFile(path.join(extension, "Info.plist"), "utf8"));
  const entitlements = plist.parse(
    await readFile(path.join(extension, "RefractNotificationService.entitlements"), "utf8"),
  );
  assert.equal(info.CFBundleShortVersionString, "2.3.4");
  assert.equal(info.CFBundleVersion, "19");
  assert.deepEqual(info.NSUserActivityTypes, ["INSendMessageIntent"]);
  assert.equal(info.NSExtension.NSExtensionPointIdentifier, "com.apple.usernotifications.service");
  assert.deepEqual(
    { ...entitlements },
    {
      [capability]: true,
      "keychain-access-groups": ["$(AppIdentifierPrefix)chat.refract.test.shared"],
    },
  );
  assert.equal(
    await readFile(path.join(extension, "NotificationService.swift"), "utf8"),
    await readFile(new URL("../ios-extensions/NotificationService/NotificationService.swift", import.meta.url), "utf8"),
  );
});

test("EAS provisions the extension with the same communication capability as the generated target", () => {
  const value = appConfig({ config: { ios: {} } });
  const [extension] = value.extra.eas.build.experimental.ios.appExtensions;
  assert.equal(extension.entitlements[capability], true);
  assert.equal(extension.bundleIdentifier, `${value.ios.bundleIdentifier}.NotificationService`);
  assert.deepEqual(extension.entitlements["keychain-access-groups"], [
    `$(AppIdentifierPrefix)${value.ios.bundleIdentifier}.shared`,
  ]);
});
