import { useEffect, useId, useState } from "react";
import {
  api,
  AUTH_PROVIDER_ID_PATTERN,
  AUTH_PROVIDER_PREFIX,
  CONFIG_KEYS,
  CONFIG_PAGES,
  ConfigValueError,
  configProviderId,
  normalizeConfigValue,
  toApiErrorResponse,
  type ConfigGroup,
  type IConfigKey,
  type IInstanceConfigResponse,
  type IInstanceStorageStatus,
  type IUpdateInstanceConfig,
} from "@refract-chat/sdk";
import {
  AlertTriangle,
  Bell,
  Gauge,
  Globe,
  HardDrive,
  Image,
  KeyRound,
  MessagesSquare,
  Settings2,
  UserRound,
  Video,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "../contexts/AuthContext";
import { useDisplayName } from "../hooks/useDisplayName";
import { instanceStore } from "../lib/stores/instanceStore";
import { InstancePushRelaySettings } from "./InstancePushRelaySettings";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { OptionTab, OptionTabList } from "./ui/option-tabs";
import { Switch } from "./ui/switch";
import { cn } from "./ui/utils";
import { InfoHint } from "./ui/info-hint";

type Values = IInstanceConfigResponse["values"];
type Entry = { key: string; entry: IConfigKey };

const ICONS: Record<string, LucideIcon> = {
  signin: KeyRound,
  media: Image,
  profiles: UserRound,
  streaming: Video,
  servers: MessagesSquare,
  federation: Globe,
  advanced: Settings2,
};

// every settings page comes from the catalogue; push relay registration is not a setting, so it is added here
const TABS = [
  ...CONFIG_PAGES.map((page) => ({ ...page, icon: ICONS[page.id] ?? Gauge })),
  {
    id: "notifications",
    title: "Notifications",
    description: "Mobile push delivery and relay registration.",
    groups: [],
    icon: Bell,
  },
  {
    id: "status",
    title: "Status",
    description: "Where this server keeps the files it can't lose. Keep them with the database in every backup.",
    groups: [],
    icon: HardDrive,
  },
] as const;

const PROVIDER_FIELDS = CONFIG_KEYS.filter((entry) => entry.key.startsWith(`${AUTH_PROVIDER_PREFIX}*.`));
const SELECT_CLASS = "w-full rounded-md border border-input bg-input-background text-foreground px-3 py-2";

/** What an input shows for a value. Lists are edited comma-separated, secrets start empty. */
function textOf({ entry }: Entry, value: unknown): string {
  if (entry.secret) return "";
  if (Array.isArray(value)) return value.join(", ");
  return value === undefined || value === null ? "" : String(value);
}

function valueOf({ entry }: Entry, text: string): unknown {
  if (entry.type === "boolean") return text === "true";
  if (entry.type === "integer" || entry.type === "number") return text.trim() === "" ? NaN : Number(text);
  if (entry.type === "extensions" || entry.type === "domains")
    return text
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  return text;
}

const savedValue = (values: Values, { key, entry }: Entry) => values[key]?.value ?? entry.default;

/** The changes among these fields, checked as the server will check them. Throws a ConfigValueError. */
function changesIn(fields: Entry[], values: Values, drafts: Record<string, string>, ceilingMb: number) {
  const changes: Record<string, unknown> = {};
  for (const field of fields) {
    const draft = drafts[field.key];
    if (draft === undefined || (field.entry.secret && !draft)) continue;
    // named by its label, as the admin sees it
    const value = normalizeConfigValue(field.entry, field.entry.label, valueOf(field, draft));
    const ceiling = field.entry.uploadCeiling === "bytes" ? ceilingMb * 1024 * 1024 : ceilingMb;
    if (field.entry.uploadCeiling && (value as number) > ceiling)
      throw new ConfigValueError(`${field.entry.label} can't be above this server's upload limit of ${ceilingMb} MB`);
    if (field.entry.secret || JSON.stringify(value) !== JSON.stringify(savedValue(values, field)))
      changes[field.key] = value;
  }
  return changes;
}

type PageState = {
  values: Values;
  ceilingMb: number;
  drafts: Record<string, string>;
  setDraft: (key: string, text: string) => void;
  saving: string | null;
  errors: Record<string, string>;
  /** save, then forget the drafts of `keys`; returns whether it worked */
  save: (section: string, changes: IUpdateInstanceConfig, keys: string[], done: string) => Promise<boolean>;
  fail: (section: string, message: string) => void;
};

/** One setting, with who changed it and when, and a way back to its default. */
function Field({ field, state, disabled: saving }: { field: Entry; state: PageState; disabled: boolean }) {
  const getDisplayName = useDisplayName();
  const { instanceRole } = useAuth();
  const { key, entry } = field;
  // admins may change everything; moderators only what is marked for them
  const canEdit = instanceRole === "ADMIN" || (instanceRole === "MOD" && entry.editRole === "MOD");
  const disabled = saving || !canEdit;
  const id = `config-${key}`;
  const saved = state.values[key];
  const text = state.drafts[key] ?? textOf(field, savedValue(state.values, field));
  const detailsId = `${id}-details`;

  const modified = saved?.isSet
    ? `Last modified ${saved.updatedAt ? new Date(saved.updatedAt).toLocaleString() : "at an unknown time"}${
        saved.updatedBy ? ` by ${getDisplayName(saved.updatedBy)}` : ""
      }`
    : entry.secret
      ? "Not set"
      : "Default value";
  const secretNote =
    entry.secret && saved?.isSet && !saved.unreadable ? "Never shown again; leave blank to keep it." : null;
  const reset = saved?.isSet && !configProviderId(key) && (
    <button
      type="button"
      className="text-xs underline text-foreground/70 hover:text-foreground"
      disabled={disabled}
      onClick={() =>
        void state.save(entry.group, { values: { [key]: null } }, [key], `${entry.label} back to its default`)
      }>
      Reset to default
    </button>
  );
  const info = (
    <div className="space-y-1">
      {canEdit && saved?.unreadable && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive/50 bg-destructive/15 p-2 text-sm font-medium">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-destructive" />
          <span>
            This saved value can't be decrypted, so it is being treated as empty and won't work. Enter it again and
            save. If this comes back, compare the instance key under Status with the one in your backups, and check that
            DATA_DIR is on persistent storage.
          </span>
        </div>
      )}
      {canEdit && (
        <p id={detailsId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground/50">
          <code className="rounded bg-foreground/10 px-1 font-mono">{key}</code>
          <span>{modified}</span>
          {secretNote && <span>{secretNote}</span>}
          {reset}
        </p>
      )}
    </div>
  );

  // what the setting does is behind the icon; who changed it, and its key, stay in view below
  const label = (
    <div className="flex items-center">
      <label htmlFor={id}>{entry.label}</label>
      <InfoHint label={`About ${entry.label}`}>{entry.description}</InfoHint>
    </div>
  );

  if (entry.type === "boolean")
    return (
      <div className="flex items-start justify-between gap-3">
        <div>
          {label}
          {info}
        </div>
        <Switch
          id={id}
          aria-describedby={detailsId}
          checked={text === "true"}
          disabled={disabled}
          onCheckedChange={(checked) => state.setDraft(key, String(checked))}
        />
      </div>
    );
  return (
    <div className="space-y-2">
      {label}
      {entry.type === "enum" ? (
        <select
          id={id}
          className={SELECT_CLASS}
          aria-describedby={detailsId}
          value={text}
          disabled={disabled}
          onChange={(event) => state.setDraft(key, event.target.value)}>
          {entry.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <Input
          id={id}
          aria-describedby={detailsId}
          type={entry.secret ? "password" : entry.type === "integer" || entry.type === "number" ? "number" : "text"}
          autoComplete={entry.secret ? "new-password" : "off"}
          spellCheck={false}
          min={entry.min}
          max={entry.max !== undefined && entry.max < Number.MAX_SAFE_INTEGER ? entry.max : undefined}
          value={text}
          disabled={disabled}
          placeholder={entry.secret && saved?.isSet ? "Saved — enter a replacement" : undefined}
          onChange={(event) => state.setDraft(key, event.target.value)}
        />
      )}
      {info}
    </div>
  );
}

function SectionError({ message }: { message?: string }) {
  return message ? (
    <p role="alert" className="text-sm text-red-400">
      {message}
    </p>
  ) : null;
}

/** A group of settings, saved together; only what changed is sent. */
function GroupSection({ group, title, state }: { group: ConfigGroup; title: string; state: PageState }) {
  const fields = CONFIG_KEYS.filter((entry) => entry.group === group).map((entry) => ({ key: entry.key, entry }));
  const disabled = state.saving === group;
  const submit = () => {
    try {
      const changes = changesIn(fields, state.values, state.drafts, state.ceilingMb);
      if (!Object.keys(changes).length) return;
      void state.save(
        group,
        { values: changes },
        fields.map((field) => field.key),
        `${title} saved`,
      );
    } catch (error) {
      if (!(error instanceof ConfigValueError)) throw error;
      state.fail(group, error.message);
    }
  };
  return (
    <section className="space-y-4 rounded-lg border border-foreground/10 bg-foreground/5 p-6" aria-label={title}>
      <h3 className="text-lg font-semibold text-foreground">{title}</h3>
      {fields.some(({ entry }) => entry.uploadCeiling) && (
        <p className="text-xs text-foreground/60">Sizes can be up to this server's limit of {state.ceilingMb} MB.</p>
      )}
      {fields.map((field) => (
        <Field key={field.key} field={field} state={state} disabled={disabled} />
      ))}
      <SectionError message={state.errors[group]} />
      <Button disabled={disabled} onClick={submit}>
        {disabled
          ? "Saving…"
          : `Save ${/^[A-Z]{2}/.test(title) ? title : title.charAt(0).toLowerCase() + title.slice(1)}`}
      </Button>
    </section>
  );
}

/** OAuth and OpenID Connect providers: one card each, saved or removed whole. */
function ProvidersSection({ title, state }: { title: string; state: PageState }) {
  const [added, setAdded] = useState<string[]>([]);
  const [newName, setNewName] = useState("");
  const saved = [
    ...new Set(
      Object.keys(state.values)
        .map(configProviderId)
        .filter((id): id is string => !!id),
    ),
  ];
  const providers = [...saved, ...added.filter((id) => !saved.includes(id))];

  return (
    <section className="space-y-4 rounded-lg border border-foreground/10 bg-foreground/5 p-6" aria-label={title}>
      <div>
        <h3 className="text-lg font-semibold text-foreground">{title}</h3>
        <p className="text-xs text-foreground/60">
          Each is a button on the sign-in page. Register <code>{`${location.origin}/oauth/<name>/callback`}</code> as
          the redirect address with the provider.
        </p>
      </div>
      {providers.map((id) => {
        const fields = PROVIDER_FIELDS.map((entry) => ({ key: entry.key.replace("*", id), entry }));
        const section = `provider:${id}`;
        const disabled = state.saving === section;
        const submit = () => {
          try {
            // a provider is saved whole, so each required setting needs a value, here or saved before
            for (const { key, entry } of fields)
              if (entry.required && !state.values[key]?.isSet && !state.drafts[key]?.trim() && !entry.default)
                throw new ConfigValueError(`${entry.label} can't be empty`);
            const changes = changesIn(fields, state.values, state.drafts, state.ceilingMb);
            if (!Object.keys(changes).length) return;
            void state
              .save(
                section,
                { values: changes },
                fields.map((field) => field.key),
                `${id} saved`,
              )
              .then((ok) => ok && setAdded((current) => current.filter((other) => other !== id)));
          } catch (error) {
            if (!(error instanceof ConfigValueError)) throw error;
            state.fail(section, error.message);
          }
        };
        return (
          <fieldset key={id} className="space-y-3 rounded-md border border-foreground/10 p-4">
            <legend className="px-1 font-medium">{id}</legend>
            {fields.map((field) => (
              <Field key={field.key} field={field} state={state} disabled={disabled} />
            ))}
            <SectionError message={state.errors[section]} />
            <div className="flex flex-wrap gap-2">
              <Button disabled={disabled} onClick={submit}>
                Save {id}
              </Button>
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() =>
                  saved.includes(id)
                    ? void state.save(
                        section,
                        { removeProviders: [id] },
                        fields.map((field) => field.key),
                        `${id} removed`,
                      )
                    : setAdded(added.filter((other) => other !== id))
                }>
                Remove {id}
              </Button>
            </div>
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-2">
          <label htmlFor="config-new-provider">New provider name</label>
          <Input
            id="config-new-provider"
            value={newName}
            placeholder="google"
            onChange={(event) => setNewName(event.target.value.toLowerCase())}
          />
        </div>
        <Button
          variant="outline"
          disabled={!AUTH_PROVIDER_ID_PATTERN.test(newName) || providers.includes(newName)}
          onClick={() => {
            setAdded([...added, newName]);
            setNewName("");
          }}>
          Add provider
        </Button>
      </div>
    </section>
  );
}

/**
 * What the server process actually reads: a secret setting that can't be decrypted was saved with another instance
 * key than the one shown here, so this is what to compare with the key file in a backup.
 */
function StorageStatus({ storage }: { storage: IInstanceStorageStatus }) {
  const rows: [string, string][] = [
    ["Data directory (DATA_DIR)", storage.dataDir],
    ["Media storage", storage.mediaStorage === "local" ? `On this server, in ${storage.dataDir}` : "S3"],
    ["Instance key", storage.instanceKey.path],
    ["Instance key's public key", storage.instanceKey.publicKey],
    ["Federation key", storage.federationKeyPath],
  ];
  return (
    <dl className="grid gap-x-4 gap-y-3 rounded-lg border border-border bg-card p-4 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-foreground/60">{label}</dt>
          <dd className="min-w-0 break-all font-mono text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The instance's settings: one tab per page of CONFIG_PAGES, a section per group, every key in CONFIG_KEYS. */
export function InstanceConfigSettings() {
  const { instanceRole } = useAuth();
  const id = useId();
  const [active, setActive] = useState<string>(TABS[0].id);
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([TABS[0].id]));
  const [response, setResponse] = useState<IInstanceConfigResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (instanceRole !== "ADMIN") return;
    let current = true;
    api.admin.getConfig().then(
      (loaded) => current && setResponse(loaded),
      (error) => current && setLoadError(toApiErrorResponse(error).message || "Settings could not be loaded."),
    );
    return () => {
      current = false;
    };
  }, [instanceRole]);

  const select = (tab: string) => {
    setActive(tab);
    setVisited((current) => (current.has(tab) ? current : new Set([...current, tab])));
  };

  const state: PageState | null = response && {
    values: response.values,
    ceilingMb: response.uploadCeilingMb,
    drafts,
    setDraft: (key, text) => setDrafts((current) => ({ ...current, [key]: text })),
    saving,
    errors,
    fail: (section, message) => setErrors((current) => ({ ...current, [section]: message })),
    save: async (section, changes, keys, done) => {
      setSaving(section);
      setErrors((current) => ({ ...current, [section]: "" }));
      try {
        setResponse(await api.admin.updateConfig(changes));
        setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !keys.includes(key))));
        toast.success(done);
        // what clients are told about the instance (GIF search, limits) follows the saved settings
        void instanceStore.load();
        return true;
      } catch (error) {
        setErrors((current) => ({
          ...current,
          [section]: toApiErrorResponse(error).message || "Settings could not be saved.",
        }));
        return false;
      } finally {
        setSaving(null);
      }
    },
  };

  return (
    <div className="min-w-0 space-y-5">
      <div className="space-y-1">
        <div className="flex items-center">
          <h2 className="text-2xl font-bold text-foreground">Configuration</h2>
          <InfoHint>
            Manage settings for everyone on this instance. Changes apply as soon as each section is saved.
          </InfoHint>
        </div>
      </div>
      {instanceRole !== "ADMIN" ? (
        <p className="text-sm text-foreground/60">Only instance administrators can change these settings.</p>
      ) : (
        <>
          {/* one row: icons alone until the dialog is wide enough for every label */}
          <div className="@container">
            <OptionTabList aria-label="Configuration sections" className="flex-nowrap">
              {TABS.map(({ id: tab, title, icon: Icon }) => (
                <OptionTab
                  key={tab}
                  id={`${id}-tab-${tab}`}
                  selected={active === tab}
                  aria-controls={`${id}-panel-${tab}`}
                  title={title}
                  className="min-w-0 flex-auto px-2"
                  onClick={() => select(tab)}>
                  <Icon size={16} aria-hidden="true" className="shrink-0" />
                  {/* not-sr-only resets white-space, so the label has to ask for one line again */}
                  <span className="sr-only @4xl:not-sr-only @4xl:whitespace-nowrap">{title}</span>
                </OptionTab>
              ))}
            </OptionTabList>
          </div>
          {TABS.map(({ id: tab, description, groups }) => (
            <div
              key={tab}
              id={`${id}-panel-${tab}`}
              role="tabpanel"
              aria-labelledby={`${id}-tab-${tab}`}
              hidden={active !== tab}
              tabIndex={0}
              className={cn(
                "space-y-5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active !== tab && "hidden",
              )}>
              {/* Load on first visit, then keep drafts and save feedback when changing tabs. */}
              {visited.has(tab) && (
                <>
                  <p className="text-sm text-foreground/60">{description}</p>
                  {tab === "notifications" ? (
                    <InstancePushRelaySettings />
                  ) : !state || !response ? (
                    <p role={loadError ? "alert" : "status"}>{loadError ?? "Loading settings…"}</p>
                  ) : tab === "status" ? (
                    <StorageStatus storage={response.storage} />
                  ) : (
                    groups.map(({ id: group, title }) =>
                      group === "authProviders" ? (
                        <ProvidersSection key={group} title={title} state={state} />
                      ) : (
                        <GroupSection key={group} group={group} title={title} state={state} />
                      ),
                    )
                  )}
                </>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
