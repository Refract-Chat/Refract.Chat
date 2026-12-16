import { useState } from "react";
import { toApiErrorResponse } from "@refract-chat/sdk";
import { useAccountActions } from "../../hooks/useAccountActions";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

// matches the reset-password page; the server accepts any non-empty password
const MIN_PASSWORD_LENGTH = 8;

/** Changing the password revokes every session, this one included, so success ends at the login screen. */
export function ChangePasswordForm({ email, onCancel }: { email?: string; onCancel: () => void }) {
  const { changePassword } = useAccountActions();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (saving) return;
    if (!currentPassword || !newPassword || !confirmPassword) {
      setError("Fill in all three fields.");
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`Your new password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("The new passwords don't match.");
      return;
    }
    if (newPassword === currentPassword) {
      setError("Your new password must be different from your current one.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // signs out on success, which replaces this form with the login page and says why
      await changePassword(currentPassword, newPassword);
    } catch (changeError) {
      setError(toApiErrorResponse(changeError).message || "Your password could not be changed. Try again.");
      setSaving(false);
    }
  };

  const clearError = () => setError(null);

  return (
    <form
      aria-label="Change password"
      className="mt-3 space-y-3 border-t border-foreground/10 pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}>
      {/* lets password managers attach the new password to the right account */}
      <input type="email" name="email" autoComplete="username" value={email ?? ""} readOnly hidden />
      <div className="space-y-1">
        <label htmlFor="change-password-current" className="text-xs font-medium text-foreground/80">
          Current password
        </label>
        <Input
          id="change-password-current"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          disabled={saving}
          autoFocus
          onChange={(event) => {
            setCurrentPassword(event.target.value);
            clearError();
          }}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="change-password-new" className="text-xs font-medium text-foreground/80">
          New password
        </label>
        <Input
          id="change-password-new"
          type="password"
          autoComplete="new-password"
          placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
          value={newPassword}
          disabled={saving}
          onChange={(event) => {
            setNewPassword(event.target.value);
            clearError();
          }}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor="change-password-confirm" className="text-xs font-medium text-foreground/80">
          Confirm new password
        </label>
        <Input
          id="change-password-confirm"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          disabled={saving}
          onChange={(event) => {
            setConfirmPassword(event.target.value);
            clearError();
          }}
        />
      </div>
      <p className="text-xs text-foreground/60">You'll be signed out on every device and asked to sign in again.</p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "Changing..." : "Change password"}
        </Button>
      </div>
    </form>
  );
}
