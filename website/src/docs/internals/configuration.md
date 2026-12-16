# Configuration

How Refract.Chat is configured: what lives in the environment, what lives in the database, and how a setting gets from the catalogue to the admin screen. The variable-by-variable reference is the [environment reference](../configure/environment.md).

## Two owners, two places

Every setting has exactly one owner and one home. There is no layering where one source overrides another.

|            | Environment                                                                                                                                                        | Instance settings                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Owned by   | Whoever runs the server                                                                                                                                            | The instance's admins (and moderators, per key)                                                                                                                          |
| Holds      | Infrastructure, secrets of the deployment, anything read only at startup                                                                                           | Instance behaviour                                                                                                                                                       |
| Examples   | `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, LiveKit, SMTP, `MEDIA_STORAGE`/`S3_*`, `MEDIA_MAX_FILE_SIZE_MB`, `JSON_BODY_LIMIT_BYTES`, `DATA_DIR`, `SOURCE_CODE_URL` | sign-in and OAuth providers, registration, upload types and sizes, soundboard, GIF providers and keys, profiles, streaming, request limits, federation allow/block lists |
| Changed by | Editing `.env` and restarting                                                                                                                                      | Manage instance → Config (`/api/v1/admin/config`)                                                                                                                        |
| Applies    | On restart                                                                                                                                                         | Immediately, in every process                                                                                                                                            |

**The rule for a new setting:** if it needs a restart to take effect, or only the operator should decide it, it is an environment variable. Otherwise it is an instance setting. A value may be both bounded by the environment and chosen by admins: `MEDIA_MAX_FILE_SIZE_MB` is the operator's ceiling, and `uploads.maxFileSizeMb` (plus the soundboard and emoji sizes) is the admins' choice beneath it.

## The catalogue (`sdk/src/configKeys.ts`)

Instance settings are defined in code, in the SDK, so the backend and the admin screens share one definition. The database holds only values.

`CONFIG_KEYS` lists every setting as an `IConfigKey`:

| Field                   | Meaning                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `key`                   | Dotted path, e.g. `soundboard.maxSoundsPerServer`. Stored, so **never rename a key**; add a new one. A `*` segment stands for a name the admin chooses (`auth.providers.*.clientId`) |
| `label`, `description`  | What the admin screen shows                                                                                                                                                          |
| `group`                 | The section it appears in                                                                                                                                                            |
| `type`                  | `boolean`, `integer`, `number`, `string`, `token` (URL-safe), `enum`, `url`, `origin`, `extensions`, `domains`                                                                       |
| `default`               | The value while nothing is saved                                                                                                                                                     |
| `min`, `max`, `options` | Range for numbers; allowed values for `enum`, or the allowed subset for an `extensions` list                                                                                         |
| `secret`                | Stored sealed, never returned                                                                                                                                                        |
| `required`              | Can't be empty; for a provider, must be set before the provider can be saved                                                                                                         |
| `uploadCeiling`         | A size (`mb` or `bytes`) that may not exceed `MEDIA_MAX_FILE_SIZE_MB`                                                                                                                |
| `editRole`              | `ADMIN`, or `MOD` to let moderators change it too                                                                                                                                    |

`normalizeConfigValue(entry, name, value)` validates and normalizes a value (lowercases extensions, normalizes domains, trims strings, reduces an origin to `scheme://host`) and throws `ConfigValueError`. The server uses it on save and on load; the admin screen uses it before sending, so an error shows without a round trip.

`CONFIG_PAGES` orders the admin screen: each page lists the groups it shows as sections. A key added to an existing group appears on that page automatically; a new group needs one line in `CONFIG_PAGES` (the SDK test checks every group is on exactly one page and every key has a label).

### OAuth providers

A sign-in provider is not a fixed key: it is the set of `auth.providers.<name>.*` keys, matched by the `*` pattern (`findConfigKey`, `configProviderId`). `<name>` matches `AUTH_PROVIDER_ID_PATTERN` and is what linked accounts store as their method, so it should not change once people sign in with it.

A provider is handled as one unit everywhere above the rows: `ConfigLibrary.getAuthMethods()` builds one object per name (its client secret is opened only when read), the API lists each provider's keys, the admin screen shows one card per provider, a save is refused unless every `required` field is set (saved or in the same change), and `removeProviders` deletes all of a provider's keys by exact key.

## Storage

One table, `ConfigValues` (`backend/models/configvalue.js`):

| Column                   |                                                               |
| ------------------------ | ------------------------------------------------------------- |
| `key`                    | Primary key; a catalogue key, or a provider's concrete key    |
| `value`                  | JSON text, or a sealed string for a secret key                |
| `updatedBy`              | The user who last changed it (`SET NULL` if they are deleted) |
| `createdAt`, `updatedAt` |                                                               |

A row exists only for a value that has been saved; `null` in a change deletes the row and the key goes back to its default. On load, a row whose key is no longer in the catalogue is ignored (not deleted, so a downgrade keeps it), and a row the catalogue no longer accepts (a narrowed range, a corrupted value) is ignored with a logged error, so the default applies.

### Secrets

Secret values are sealed with the instance's own X25519 key (`backend/src/lib/instanceKey.ts`), a PKCS#8 PEM file in `DATA_DIR`, created on first start like the federation signing key. Each value is sealed to the public key with a fresh ephemeral key (X25519, HKDF-SHA256, AES-256-GCM) into one string: `v1:<ephemeral key>:<iv>:<tag>:<ciphertext>`.

- The key file is never in the database. **Back it up with the database**: without it, secret settings must be entered again.
- Secrets stay sealed in memory and are opened when a getter reads them.
- A secret that can't be opened (the key file was replaced) reads as empty, is logged once, and is reported to the admin screen as `unreadable` so it can be entered again. Nothing else stops working.
- The API never returns a secret's value; an empty secret in a change keeps the saved one.

## Runtime

```
CONFIG_KEYS (SDK) ──► ConfigLibrary.update() ──► ConfigStore.write() ──► ConfigValues
                       validate, ceiling,           transaction,          │
                       providers, roles             reload, publish ──────┤ Redis "config:changed"
                                                                          ▼
    sync callers ◄── ConfigLibrary.get*() ◄── ConfigStore snapshot (every process reloads)
```

- **`ConfigLibrary`** (`backend/src/lib/config.ts`) is the only way code reads configuration. `initialize()` reads and checks the environment once, and stops startup on a bad value. Its getters (`getUploadConfig`, `getAuthMethods`, `getFederationConfig`, `getGifConfig`, …) combine the environment with the instance settings and are synchronous, so callers never await configuration. `update()` validates a change against the catalogue, the upload ceiling, edit roles, provider completeness and cross-key rules (`servers.joinDefault` needs `servers.defaultServerId`), then saves it.
- **`ConfigStore`** (`backend/src/lib/configStore.ts`) holds the saved values in memory. `load()` reads the table; `write()` saves a change in one transaction, reloads, and publishes `config:changed`. `listen()`, called by every long-running worker at startup (`src/index.ts`), reloads on that message, so a save in the web process applies in cron, inbox and outbox too.
- **`InstanceSettingsService`** groups the profile, streaming, rate-limit and upload settings the way the request checks and the public `/instance` details use them. It only reads.
- After a save, the controller emits `instance:settings:changed`, and clients refetch `/instance`.

Startup order (`src/index.ts`): Redis, `ConfigLibrary.initialize()`, `InstanceKey.ensure()`, `ConfigLibrary.load()`, then the worker (which also starts `ConfigStore.listen()`). Tasks run after the load, so CLI commands see the saved settings.

## API

`GET /api/v1/admin/config` (admins and moderators) returns `{ values, uploadCeilingMb }`: every catalogue key and each provider's keys, as `{ value, isSet, updatedAt, updatedBy, unreadable? }`, with no `value` for a secret.

`PATCH /api/v1/admin/config` takes `{ values: { key: value }, removeProviders: [] }` and saves it all or nothing: `null` resets a key, an empty secret keeps it, each key's `editRole` is checked. Invalid input is `400 invalid_parameters` with the reason (from `ConfigValueError`). It returns the same shape as `GET`.

## Admin screen

`frontend/src/components/InstanceConfigSettings.tsx` is built entirely from `CONFIG_PAGES` and `CONFIG_KEYS`: a tab per page (plus Notifications, for push relay registration, which is not a setting), a section per group, a field per key chosen by its type. Each field shows its key and when and by whom it was last changed (only to those who may edit it), with a reset to the default. Each section saves only what changed in it and checks values before sending. Sign-in providers render as cards. There is nothing to add in the frontend for a new key.

## Adding or changing a setting

1. **Decide where it lives** (the rule above). An environment variable goes in `readEnvironment()` in `config.ts`, `backend/.env.example`, `docker/.env.example` and the [environment reference](../configure/environment.md).
2. **For an instance setting**, add an entry to `CONFIG_KEYS` in its group (with `label`, `description`, `default`, limits, `editRole`), and read it through a `ConfigLibrary` getter, never from `ConfigStore` in feature code.
3. **If it is public**, add it to what `/instance` reports (`backend/src/controllers/instance.ts`) and the SDK type.
4. **Tests:** `setTestConfig({ key: value })` saves settings for one test (they reset with the database after each); `withEnvironment({ NAME: "value" }, fn)` changes the environment for one block; `ConfigLibrary.setFederationConfigForTests()` overrides federation without saving.
5. **Never rename or reuse a key.** To retire one, remove it from the catalogue: stored values are then ignored.

## Command line

| Command                                               |                                                                                          |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `printf '%s' "$PW" \| yarn cli --reset-owner <email>` | New password for user 1 (the instance owner), made an admin; fails if user 1 was deleted |
