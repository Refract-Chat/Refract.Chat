import { useEffect, useState } from "react";
import { api, toApiErrorResponse } from "@refract-chat/sdk";
import { toast } from "sonner";
import { useAuth } from "../../contexts/AuthContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { profileStore } from "../../lib/stores/profileStore";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InfoHint } from "../ui/info-hint";

export function UsernameSettings() {
  const currentUser = useCurrentUser();
  const { refreshUser } = useAuth();
  const [username, setUsername] = useState(currentUser?.username ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setUsername(currentUser?.username ?? "");
    setError(null);
  }, [currentUser?.id, currentUser?.username]);

  const changed = username.trim() !== currentUser?.username;
  const valid = !!username.trim() && username.trim().length <= 255 && !/[\u0000-\u001f\u007f]/.test(username);
  const save = async () => {
    if (!currentUser || saving || !changed || !valid) return;
    setSaving(true);
    setError(null);
    try {
      await api.user.updateUserProfile({ username: username.trim() });
      await refreshUser();
      profileStore.invalidate(currentUser.id);
      toast.success("Username saved");
    } catch (saveError) {
      setError(toApiErrorResponse(saveError).message || "Your username could not be saved. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="space-y-3 rounded-lg border border-foreground/10 bg-foreground/5 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}>
      <div className="flex items-center">
        <label htmlFor="account-username" className="text-sm font-medium text-foreground">
          Username
        </label>
        <InfoHint id="account-username-help">
          Your account username is shown across this instance. Use Edit Profile to change your display name.
        </InfoHint>
      </div>
      <div className="flex flex-wrap gap-3">
        <Input
          id="account-username"
          name="username"
          autoComplete="username"
          value={username}
          maxLength={255}
          required
          disabled={saving || !currentUser}
          aria-invalid={!!error || (changed && !valid)}
          aria-describedby={error ? "account-username-error" : "account-username-help"}
          onChange={(event) => {
            setUsername(event.target.value);
            setError(null);
          }}
          className="min-w-0 flex-1"
        />
        <Button type="submit" disabled={saving || !currentUser || !changed || !valid}>
          {saving ? "Saving..." : "Save username"}
        </Button>
      </div>
      {error ? (
        <p id="account-username-error" role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}
