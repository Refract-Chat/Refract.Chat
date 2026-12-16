import { describe, it, before, beforeEach, after } from "mocha";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { io as ioClient } from "socket.io-client";
import { ConfigValueError, DEFAULT_ATTACHMENT_EXTENSIONS, SocketEventType } from "@refract-chat/sdk";
import { waitForEvent } from "../socket-helpers";
import { apiFetch, createTestServer, createTestUser, setTestConfig, withEnvironment } from "../helpers";
import UserService from "../../src/services/user";
import ConfigLibrary from "../../src/lib/config";
import ConfigStore from "../../src/lib/configStore";
import InstanceKey from "../../src/lib/instanceKey";
import FederationPolicy from "../../src/federation/policy";
import database from "../../models";

const SECRET = "config-test-client-secret";

const provider = (id: string, fields: Record<string, unknown> = {}) =>
  Object.fromEntries(
    Object.entries({
      clientId: "refract",
      clientSecret: SECRET,
      authUrl: "https://sso.example.test/auth",
      tokenUrl: "https://sso.example.test/token",
      userInfoUrl: "https://sso.example.test/userinfo",
      ...fields,
    }).map(([field, value]) => [`auth.providers.${id}.${field}`, value]),
  );

describe("instance configuration", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let admin: Awaited<ReturnType<typeof createTestUser>>;
  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });
  beforeEach(async () => {
    admin = await createTestUser("config-admin@example.test");
    await UserService.setInstanceRole(admin.id, "ADMIN");
  });

  it("starts from the catalogue defaults", () => {
    const auth = ConfigLibrary.getAuthConfig();
    assert.equal(auth.registrationPolicy, "open");
    assert.deepEqual(
      auth.authMethods.map((method) => method.methodKey),
      ["email"],
    );
    assert.deepEqual(ConfigLibrary.getUploadConfig().attachmentExtensions, DEFAULT_ATTACHMENT_EXTENSIONS);
    // GIF search stays off until a provider is set up
    assert.equal(ConfigLibrary.getGifConfig().enabled, false);
    assert.equal(ConfigLibrary.getFederationConfig().enabled, false);
  });

  it("turns federation on and off from the saved setting, skipping queued work while off", async () => {
    const save = (enabled: boolean) =>
      ConfigLibrary.update({ "federation.enabled": enabled }, [], { userId: null, role: "ADMIN" });
    const handled: string[] = [];
    const job = FederationPolicy.whileEnabled(async (name: string) => void handled.push(name));

    await save(true);
    assert.equal(FederationPolicy.isEnabled(), true);
    await job("while on");
    // a worker that missed the reload still sees it off, and reads the settings again rather than drop the job
    ConfigStore.resetForTests();
    assert.equal(FederationPolicy.isEnabled(), false);
    await job("after a missed reload");
    await save(false);
    assert.equal(FederationPolicy.isEnabled(), false);
    await job("while off");
    assert.deepEqual(handled, ["while on", "after a missed reload"]);
  });

  it("reads the operator's settings from the environment and refuses bad ones", async () => {
    await withEnvironment({ MEDIA_MAX_FILE_SIZE_MB: "50" }, async () => {
      assert.equal(ConfigLibrary.getUploadConfig().maxAllowedFileSizeMb, 50);
      // a saved limit above a lowered ceiling is held to it
      assert.equal(ConfigLibrary.getUploadConfig().maxFileSizeMb, 50);
    });
    const invalid: Record<string, string>[] = [
      { MEDIA_STORAGE: "ftp" },
      { MEDIA_STORAGE: "s3" },
      { MEDIA_MAX_FILE_SIZE_MB: "0" },
      { JSON_BODY_LIMIT_BYTES: "lots" },
      { FEDERATION_QUEUE_WORKERS: "elsewhere" },
      { SOURCE_CODE_URL: "ftp://example.test" },
    ];
    for (const variables of invalid) {
      await assert.rejects(
        withEnvironment(variables, async () => undefined),
        Error,
        JSON.stringify(variables),
      );
    }
    // the bad environment does not linger
    assert.equal(ConfigLibrary.getMediaConfig().storage, "local");
  });

  it("saves values, applies them at once and resets them with null", async () => {
    await setTestConfig({
      "servers.buzzCooldownSeconds": 5,
      "uploads.attachmentExtensions": [".PNG", "pdf"],
      "federation.blockedInstances": ["Bad.Example.test"],
    });
    assert.equal(ConfigLibrary.getBuzzConfig().cooldownSeconds, 5);
    assert.deepEqual(ConfigLibrary.getUploadConfig().attachmentExtensions, ["png", "pdf"]);
    assert.deepEqual(ConfigLibrary.getFederationConfig().blockedInstances, ["bad.example.test"]);
    const row = await database.ConfigValue.findByPk("servers.buzzCooldownSeconds");
    assert.equal(row.value, "5");

    await setTestConfig({ "servers.buzzCooldownSeconds": null });
    assert.equal(ConfigLibrary.getBuzzConfig().cooldownSeconds, 60);
    assert.equal(await database.ConfigValue.findByPk("servers.buzzCooldownSeconds"), null);
  });

  it("rejects invalid changes without saving any of them", async () => {
    for (const values of [
      { "not.a.setting": true },
      { "auth.registrationPolicy": "anyone" },
      { "uploads.maxFileSizeMb": ConfigLibrary.getUploadCeilingMb() + 1 },
      { "soundboard.maxFileSizeMb": ConfigLibrary.getUploadCeilingMb() + 1 },
      { "servers.joinDefault": true },
      { "profiles.videoImages": true, "servers.botsPerServer": 0 },
      provider("partial", { clientSecret: undefined, tokenUrl: undefined }),
      // the only sign-in method
      { "auth.email.enabled": false },
    ]) {
      const defined = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
      await assert.rejects(setTestConfig(defined), ConfigValueError, JSON.stringify(values));
    }
    assert.equal(await database.ConfigValue.count(), 0);
  });

  it("keeps a provider's secret sealed, and opens it only for sign-in", async () => {
    await setTestConfig(provider("keycloak", { position: 2 }));
    const method = ConfigLibrary.getAuthMethod("keycloak") as any;
    assert.equal(method.oauth.clientSecret, SECRET);
    const stored = await database.ConfigValue.findByPk("auth.providers.keycloak.clientSecret");
    assert.ok(stored.value.startsWith("v1:"));
    assert.ok(!stored.value.includes(SECRET));

    // an empty secret keeps the saved one
    await setTestConfig({ "auth.providers.keycloak.clientId": "renamed", "auth.providers.keycloak.clientSecret": "" });
    assert.equal((ConfigLibrary.getAuthMethod("keycloak") as any).oauth.clientId, "renamed");
    assert.equal((ConfigLibrary.getAuthMethod("keycloak") as any).oauth.clientSecret, SECRET);

    // switched off, it is not offered; removed, its keys are gone
    await setTestConfig({ "auth.providers.keycloak.enabled": false });
    assert.equal(ConfigLibrary.getAuthMethod("keycloak"), undefined);
    // removing one provider leaves a similarly named one alone
    await setTestConfig(provider("my_sso"));
    await setTestConfig(provider("myxsso"));
    await setTestConfig({}, ["keycloak", "my_sso"]);
    assert.ok(ConfigLibrary.getAuthMethod("myxsso"));
    await setTestConfig({}, ["myxsso"]);
    assert.equal(await database.ConfigValue.count(), 0);
  });

  it("keeps a sign-in method on, and lets an instance without one turn email sign-in back on", async () => {
    // a provider lets email sign-in go off, but then it can't go too
    await setTestConfig({ ...provider("keycloak"), "auth.email.enabled": false });
    const enabledMethods = () =>
      ConfigLibrary.getEnabledAuthMethods()
        .filter((method) => method.enabled)
        .map((method) => method.name);
    assert.deepEqual(enabledMethods(), ["keycloak"]);
    await assert.rejects(setTestConfig({ "auth.providers.keycloak.enabled": false }), ConfigValueError);
    await assert.rejects(setTestConfig({}, ["keycloak"]), ConfigValueError);
    // another provider can take its place in the same save
    await setTestConfig({ ...provider("github"), "auth.providers.keycloak.enabled": false });
    assert.deepEqual(enabledMethods(), ["github"]);
    await setTestConfig({ "auth.email.enabled": null }, ["keycloak", "github"]);

    // one saved before this check: the page offers nothing to sign in with, and the server refuses email sign-in
    await database.ConfigValue.create({ key: "auth.email.enabled", value: "false" });
    await ConfigStore.load();
    const details = await apiFetch(env.baseUrl, "/instance");
    assert.deepEqual(details.json.instanceDetails.authMethods, [
      { name: "email", enabled: false, verificationRequired: false },
    ]);
    // other changes are refused until one is on again
    await assert.rejects(setTestConfig({ "servers.buzzCooldownSeconds": 5 }), ConfigValueError);
    await setTestConfig({ "auth.email.enabled": true });
    assert.deepEqual(enabledMethods(), ["email"]);
  });

  it("seals secrets to this instance's key alone", async () => {
    const sealed = InstanceKey.seal("hello");
    assert.equal(InstanceKey.open(sealed), "hello");
    const directory = await mkdtemp(path.join(tmpdir(), "refract-instance-key-"));
    const original = process.env.DATA_DIR;
    try {
      process.env.DATA_DIR = directory;
      InstanceKey.resetForTests();
      assert.equal(InstanceKey.open(InstanceKey.seal("again")), "again");
      // another instance's key can't open it
      assert.throws(() => InstanceKey.open(sealed));
    } finally {
      process.env.DATA_DIR = original;
      InstanceKey.resetForTests();
      await rm(directory, { recursive: true, force: true });
    }
    assert.throws(() => InstanceKey.open("v1:not:a:sealed:value"));
  });

  it("serves admins every setting but no secret, and lets only admins change them", async () => {
    await setTestConfig({ ...provider("google"), "gifs.klipyApiKey": "klipy-test-key" });
    const { res, json } = await apiFetch(env.baseUrl, "/admin/config", { token: admin.token });
    assert.equal(res.status, 200);
    assert.ok(!JSON.stringify(json).includes(SECRET));
    assert.ok(!JSON.stringify(json).includes("klipy-test-key"));
    assert.equal(json.values["gifs.klipyApiKey"].isSet, true);
    assert.equal(json.values["auth.providers.google.clientId"].value, "refract");
    assert.equal(json.values["auth.registrationPolicy"].value, "open");
    assert.equal(json.values["auth.registrationPolicy"].isSet, false);
    // where its keys are, and the public half of the one in use, never the private key
    assert.deepEqual(json.storage.instanceKey, InstanceKey.describe());
    assert.equal(json.storage.instanceKey.path, path.join(json.storage.dataDir, "instance-x25519.pem"));
    assert.ok(!JSON.stringify(json.storage).includes("PRIVATE"));

    const saved = await apiFetch(env.baseUrl, "/admin/config", {
      token: admin.token,
      method: "PATCH",
      body: { values: { "auth.registrationPolicy": "closed" } },
    });
    assert.equal(saved.res.status, 200);
    assert.equal(saved.json.values["auth.registrationPolicy"].updatedBy, admin.id);
    assert.equal(ConfigLibrary.getAuthConfig().registrationPolicy, "closed");

    const invalid = await apiFetch(env.baseUrl, "/admin/config", {
      token: admin.token,
      method: "PATCH",
      body: { values: { "auth.registrationPolicy": "anyone" } },
    });
    assert.equal(invalid.res.status, 400);

    for (const role of ["MOD", "USER"] as const) {
      await UserService.setInstanceRole(admin.id, role);
      const denied = await apiFetch(env.baseUrl, "/admin/config", {
        token: admin.token,
        method: "PATCH",
        body: { values: { "auth.registrationPolicy": "open" } },
      });
      assert.equal(denied.res.status, role === "MOD" ? 400 : 403);
    }
    assert.equal(ConfigLibrary.getAuthConfig().registrationPolicy, "closed");
  });

  it("tells connected members, and publishes what changed in the instance details", async () => {
    const member = await createTestUser("config-member@example.test");
    const socket = ioClient(env.socketUrl, {
      path: "/api/socket.io",
      auth: { token: member.token },
      autoConnect: false,
      reconnection: false,
      transports: ["websocket"],
    });
    try {
      const connected = waitForEvent(socket, "connect");
      socket.connect();
      await connected;
      const changed = waitForEvent(socket, SocketEventType.INSTANCE_SETTINGS_CHANGED);
      const result = await apiFetch(env.baseUrl, "/admin/config", {
        token: admin.token,
        method: "PATCH",
        body: { values: { "streaming.screenShareMaxKbps": 6000 } },
      });
      assert.equal(result.res.status, 200);
      assert.deepEqual(await changed, {});
      const details = (await apiFetch(env.baseUrl, "/instance", { token: member.token })).json.instanceDetails;
      // not a setting: anything but NODE_ENV=production is a development instance
      assert.equal(details.developerMode, true);
      // a ceiling never saved keeps its default
      assert.deepEqual(details.streaming, {
        screenShareMaxBitrate: 6_000_000,
        cameraMaxBitrate: 3_000_000,
        audioMaxBitrate: 128_000,
      });
    } finally {
      socket.disconnect();
    }
  });

  it("keeps the instance up with a secret it can't open, and says it needs entering again", async () => {
    await setTestConfig({ "gifs.klipyApiKey": "first-test-key" });
    await database.ConfigValue.update({ value: "v1:corrupt" }, { where: { key: "gifs.klipyApiKey" } });
    await ConfigStore.load();
    const details = await apiFetch(env.baseUrl, "/instance");
    assert.equal(details.res.status, 200);
    assert.equal(details.json.instanceDetails.gifs.enabled, false);
    const { json } = await apiFetch(env.baseUrl, "/admin/config", { token: admin.token });
    assert.equal(json.values["gifs.klipyApiKey"].unreadable, true);
    await setTestConfig({ "gifs.klipyApiKey": "replacement-test-key" });
    assert.equal(ConfigLibrary.getGifConfig().enabled, true);
  });

  it("reloads what another process saved", async () => {
    await setTestConfig({ "profiles.videoImages": true });
    await database.ConfigValue.update({ value: "false" }, { where: { key: "profiles.videoImages" } });
    assert.equal(ConfigStore.get("profiles.videoImages"), true);
    await ConfigStore.load();
    assert.equal(ConfigStore.get("profiles.videoImages"), false);
  });
});
