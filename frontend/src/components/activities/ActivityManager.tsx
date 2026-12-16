import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Download,
  ExternalLink,
  Gamepad2,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  MAX_ACTIVITY_DESCRIPTION_LENGTH,
  MAX_ACTIVITY_NAME_LENGTH,
  toApiErrorResponse,
  type IActivity,
  type IActivityInput,
  type IPackagedActivity,
} from "@refract-chat/sdk";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { InfoHint } from "../ui/info-hint";

const describe = (error: unknown, fallback: string) => {
  const response = toApiErrorResponse(error);
  if (response.code === "network_error") {
    return "Couldn't reach the activities service. Check your connection and whether a browser extension or DevTools is blocking requests to this instance, then retry.";
  }
  // A catalog request has no item ID: this is a missing instance endpoint,
  // not a missing page at the activity's address.
  return response.code === "not_found"
    ? "The instance's activities service is unavailable. Update or restart the instance server, then retry."
    : response.message || fallback;
};
const blank: IActivityInput = { name: "", url: "", description: "" };

/**
 * The instance's activities: web apps that calls can open together. Some are
 * packaged with Refract and served by the instance, ready to install; others
 * are hosted on their own site (often a git repository's pages) and added by
 * address. Instance admins only.
 */
export function ActivityManager() {
  const [activities, setActivities] = useState<IActivity[] | null>(null);
  const [packaged, setPackaged] = useState<IPackagedActivity[]>([]);
  const [installing, setInstalling] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // the form adds a new one, or changes the one being edited
  const [editing, setEditing] = useState<number | null>(null);
  const [form, setForm] = useState<IActivityInput>(blank);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setActivities((await api.activity.list()).activities);
      setLoadError(null);
    } catch (error) {
      setLoadError(describe(error, "Couldn't load the activities."));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void load(), [load]);
  // what is packaged only offers a shortcut: without it, activities are still added by address
  useEffect(() => {
    api.activity.packaged().then(
      ({ activities }) => setPackaged(activities),
      () => setPackaged([]),
    );
  }, []);

  const added = (activity: IActivity) =>
    setActivities((previous) =>
      [...(previous ?? []).filter((item) => item.id !== activity.id), activity].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
    );

  const install = async (activity: IPackagedActivity) => {
    setInstalling(activity.id);
    try {
      const { name, url, description } = activity;
      added((await api.activity.create({ name, url, description })).activity);
      toast.success(`Installed ${name}`);
    } catch (error) {
      toast.error(describe(error, `Couldn't install ${activity.name}.`));
    } finally {
      setInstalling(null);
    }
  };

  const reset = () => {
    setEditing(null);
    setForm(blank);
  };

  const save = async () => {
    if (!form.name.trim() || !form.url.trim() || saving || loading) return;
    setSaving(true);
    try {
      const input = { ...form, description: form.description?.trim() || null };
      const { activity } =
        editing === null ? await api.activity.create(input) : await api.activity.update(editing, input);
      added(activity);
      setLoadError(null);
      toast.success(editing === null ? `Added ${activity.name}` : `Saved ${activity.name}`);
      reset();
      // A failed initial read may have hidden other catalog entries. Recover
      // the complete list after a successful save, retaining the saved item.
      if (loadError) await load();
    } catch (error) {
      toast.error(describe(error, "Couldn't save the activity."));
    } finally {
      setSaving(false);
    }
  };

  // its page changed, such as a push to its GitHub Pages repository: everyone gets the latest
  const refresh = async (activity: IActivity) => {
    setRefreshing(activity.id);
    try {
      const { activity: refreshed } = await api.activity.refresh(activity.id);
      setActivities((previous) => (previous ?? []).map((item) => (item.id === refreshed.id ? refreshed : item)));
      toast.success(`Refreshed ${activity.name}`, {
        description: "Calls with it open load it again, and everyone gets its latest files.",
      });
    } catch (error) {
      toast.error(describe(error, "Couldn't refresh the activity."));
    } finally {
      setRefreshing(null);
    }
  };

  const remove = async (activity: IActivity) => {
    setRemoving(activity.id);
    try {
      await api.activity.remove(activity.id);
      setActivities((previous) => (previous ?? []).filter((item) => item.id !== activity.id));
      if (editing === activity.id) reset();
      toast.success(`Removed ${activity.name}`);
    } catch (error) {
      toast.error(describe(error, "Couldn't remove the activity."));
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div>
        <div className="flex items-center">
          <h2 className="text-2xl font-bold text-foreground">Activities</h2>
          <InfoHint>
            Web apps that people can open together in a call, such as games or boards. Install one packaged with
            Refract, or add one hosted elsewhere by its published page address, for example a GitHub Pages URL. Members
            see newly added activities hosted elsewhere after reloading the app.
          </InfoHint>
        </div>
      </div>

      {packaged.length > 0 && (
        <section aria-label="Packaged with Refract" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground/50">Packaged with Refract</h3>
          <ul className="space-y-2">
            {packaged.map((activity) => {
              const installed = activities?.some((item) => item.url === activity.url) ?? false;
              return (
                <li
                  key={activity.id}
                  className="flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 px-4 py-3">
                  <Package size={18} className="shrink-0 text-primary" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">{activity.name}</p>
                    {activity.description && (
                      <p className="line-clamp-2 text-xs text-foreground/60">{activity.description}</p>
                    )}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={installed || installing !== null || activities === null}
                    aria-label={installed ? `${activity.name} is installed` : `Install ${activity.name}`}
                    onClick={() => void install(activity)}>
                    {installing === activity.id ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : installed ? (
                      <Check size={14} />
                    ) : (
                      <Download size={14} />
                    )}
                    {installed ? "Installed" : "Install"}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <form
        className="space-y-3 rounded-lg border border-foreground/10 bg-foreground/5 p-4"
        aria-label={editing === null ? "Add an activity" : "Edit activity"}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
          <Input
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
            maxLength={MAX_ACTIVITY_NAME_LENGTH}
            placeholder="Name"
            aria-label="Activity name"
            className="bg-foreground/10 border-foreground/20"
          />
          <Input
            value={form.url}
            onChange={(event) => setForm({ ...form, url: event.target.value })}
            placeholder="https://you.github.io/your-activity/"
            aria-label="Activity address"
            inputMode="url"
            className="bg-foreground/10 border-foreground/20 font-mono"
          />
        </div>
        <Textarea
          value={form.description ?? ""}
          onChange={(event) => setForm({ ...form, description: event.target.value })}
          maxLength={MAX_ACTIVITY_DESCRIPTION_LENGTH}
          placeholder="What it is, for people choosing one (optional)"
          aria-label="Activity description"
          className="min-h-14 bg-foreground/10 border-foreground/20"
        />
        <div className="flex justify-end gap-2">
          {editing !== null && (
            <Button type="button" variant="ghost" onClick={reset}>
              <X size={15} /> Cancel
            </Button>
          )}
          <Button type="submit" disabled={!form.name.trim() || !form.url.trim() || saving || loading}>
            {saving ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
            {editing === null ? "Add activity" : "Save changes"}
          </Button>
        </div>
      </form>

      {loadError ? (
        <div role="alert" className="space-y-3">
          <p className="text-sm text-destructive">{loadError}</p>
          <Button type="button" variant="outline" disabled={loading || saving} onClick={() => void load()}>
            {loading && <Loader2 size={14} className="animate-spin" />}
            {loading ? "Retrying…" : "Retry loading activities"}
          </Button>
        </div>
      ) : activities === null ? (
        <div className="flex justify-center py-8">
          <Loader2 className="animate-spin text-foreground/40" />
        </div>
      ) : activities.length === 0 ? (
        <p className="py-8 text-center text-sm text-foreground/40">No activities yet.</p>
      ) : (
        <ul className="space-y-2" aria-label="Activities">
          {activities.map((activity) => (
            <li
              key={activity.id}
              className="flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 px-4 py-3">
              <Gamepad2 size={18} className="shrink-0 text-primary" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">{activity.name}</p>
                <a
                  href={activity.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex max-w-full items-center gap-1 truncate font-mono text-xs text-foreground/50 hover:text-foreground">
                  <span className="truncate">{activity.url}</span>
                  <ExternalLink size={11} className="shrink-0" aria-hidden />
                </a>
                {activity.description && <p className="truncate text-xs text-foreground/60">{activity.description}</p>}
              </div>
              <Button
                variant="outline"
                size="sm"
                aria-label={`Edit ${activity.name}`}
                onClick={() => {
                  setEditing(activity.id);
                  setForm({ name: activity.name, url: activity.url, description: activity.description ?? "" });
                }}>
                <Pencil size={14} />
              </Button>
              <Button
                variant="outline"
                size="sm"
                aria-label={`Refresh ${activity.name}`}
                title="Load its latest version everywhere, after its page changed"
                disabled={refreshing === activity.id}
                onClick={() => void refresh(activity)}>
                <RefreshCw size={14} className={refreshing === activity.id ? "animate-spin" : undefined} />
              </Button>
              <Button
                variant="outline"
                size="sm"
                aria-label={`Remove ${activity.name}`}
                disabled={removing === activity.id}
                onClick={() => void remove(activity)}>
                {removing === activity.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
