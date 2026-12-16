import {
  api,
  CONFIG_KEYS,
  findConfigKey,
  type IInstanceConfigResponse,
  type IUpdateInstanceConfig,
} from "@refract-chat/sdk";

/** The instance's settings, from a new instance's defaults, with every save recorded. */
export function installInstanceConfigFixture() {
  if (!new URLSearchParams(location.search).has("instanceConfig")) return null;
  const control = {
    configUpdates: [] as IUpdateInstanceConfig[],
    error: null as string | null,
    values: Object.fromEntries(
      CONFIG_KEYS.filter((entry) => !entry.key.includes("*")).map((entry) => [
        entry.key,
        { ...(entry.secret ? {} : { value: entry.default }), isSet: false, updatedAt: null, updatedBy: null },
      ]),
    ) as IInstanceConfigResponse["values"],
  };
  const response = () => ({
    success: true,
    values: structuredClone(control.values),
    uploadCeilingMb: 600,
    storage: {
      dataDir: "/data",
      mediaStorage: "local",
      instanceKey: { path: "/data/instance-x25519.pem", publicKey: "MCowBQYDK2VuAyEA" },
      federationKeyPath: "/data/federation/instance-ed25519.pem",
    } as const,
  });
  api.admin.getConfig = async () => response();
  api.admin.updateConfig = async (update) => {
    if (control.error) throw { code: "internal_server_error", message: control.error };
    control.configUpdates.push(structuredClone(update));
    for (const [key, value] of Object.entries(update.values ?? {})) {
      const entry = findConfigKey(key)!;
      control.values[key] =
        value === null
          ? { ...(entry.secret ? {} : { value: entry.default }), isSet: false, updatedAt: null, updatedBy: null }
          : { ...(entry.secret ? {} : { value }), isSet: true, updatedAt: new Date(0).toISOString(), updatedBy: 1 };
    }
    for (const id of update.removeProviders ?? [])
      for (const key of Object.keys(control.values))
        if (key.startsWith(`auth.providers.${id}.`)) delete control.values[key];
    return response();
  };
  api.admin.getPushRelay = async () => ({
    success: true,
    relayUrl: "https://relay.example.test",
    instance: "chat.example.test",
    keyFingerprint: "a".repeat(64),
    credentialConfigured: false,
    credentialExpiresAt: null,
    registration: null,
  });
  return control;
}
