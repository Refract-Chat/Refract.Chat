import { useState } from "react";
import { toApiErrorResponse } from "@refract-chat/sdk";
import { useAuth } from "../../contexts/AuthContext";
import { useAccountActions } from "../../hooks/useAccountActions";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { HoldToConfirmButton } from "../HoldToConfirmButton";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { useServers } from "../../hooks/useServers";

/**
 * Deleting an account can't be undone, so it is spelled out and only happens once the button is held.
 * An email sign-in confirms it with its password; an OAuth-only account has no password to give.
 * The server has the final say (owned servers, the last instance admin), and its reason is shown here.
 */
export function DeleteAccountSettings() {
  const servers = useServers();
  const currentUser = useCurrentUser();
  const { deleteAccount } = useAccountActions();
  const { authMethods } = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!currentUser) return null;

  const needsPassword = !!authMethods?.some((method) => method.method === "email");
  const ownedCount = servers.filter((server) => server.createdBy === currentUser.id).length;
  const canConfirm = ownedCount === 0 && !working && (!needsPassword || password.length > 0);

  const close = () => {
    if (working) return;
    setOpen(false);
    setPassword("");
    setError(null);
  };

  const confirm = async () => {
    setWorking(true);
    setError(null);
    try {
      // on success the account is signed out and this whole tree is replaced, so working is left set
      await deleteAccount(needsPassword ? password : undefined);
    } catch (deleteError) {
      setError(toApiErrorResponse(deleteError).message || "Your account could not be deleted. Try again.");
      setWorking(false);
    }
  };

  return (
    <section aria-labelledby="delete-account-heading" className="space-y-3 border-t border-foreground/10 pt-6">
      <h3 id="delete-account-heading" className="text-foreground/90 font-medium uppercase text-xs tracking-wider">
        Delete account
      </h3>

      {open ? (
        <div className="space-y-4 rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-sm">
          <div className="space-y-1">
            <p className="font-medium text-foreground">This removes, for good:</p>
            <ul className="list-disc pl-5 space-y-0.5 text-foreground/70">
              <li>your profile, badges and sign-in details</li>
              <li>every session and push device, and your IP address history</li>
              <li>your friends, reactions and pending invites</li>
            </ul>
            <p className="pt-1 text-foreground/70">
              Messages, files and other shared content stay, with no author attached. This can't be undone.
            </p>
          </div>

          {ownedCount > 0 ? (
            <p role="alert" className="text-destructive">
              {ownedCount === 1 ? "You own a server." : `You own ${ownedCount} servers.`} Transfer ownership of each
              before deleting your account.
            </p>
          ) : null}

          {needsPassword ? (
            <div className="space-y-1">
              <label htmlFor="delete-account-password" className="text-xs font-medium text-foreground/80">
                Current password
              </label>
              <Input
                id="delete-account-password"
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={working}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
              />
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={working} onClick={close}>
              Keep account
            </Button>
            <HoldToConfirmButton disabled={!canConfirm} onConfirm={() => void confirm()}>
              {working ? "Deleting..." : "Hold to delete account"}
            </HoldToConfirmButton>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-red-500/30 bg-red-500/5 p-4">
          <p className="text-sm text-foreground/70">Permanently delete your account and sign out everywhere.</p>
          <Button type="button" variant="destructive" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
            Delete account
          </Button>
        </div>
      )}
    </section>
  );
}
