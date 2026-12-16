import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  api,
  createHandoffVerifier,
  handoffChallenge,
  toApiErrorResponse,
  type IAuthMethod,
  type IAuthMethodInfo,
} from "@refract-chat/sdk";
import { toast } from "sonner";
import { useAuth } from "../../contexts/AuthContext";
import { awaitHandoff } from "../../lib/loginHandoff";
import { openOAuthPopup } from "../../lib/oauthPopup";
import { electronAPI } from "../../lib/electron";
import { resolvePublicAppUrl } from "../../lib/storage";
import { ChangePasswordForm } from "./ChangePasswordForm";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InfoHint } from "../ui/info-hint";

// matches the change-password form; the server accepts any non-empty password
const MIN_PASSWORD_LENGTH = 8;

/** the one form open at a time, under the method it concerns */
type Panel =
  | { kind: "password" }
  | { kind: "email" }
  | { kind: "remove"; id: number }
  | { kind: "link"; provider: string };

const titleCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const messageOf = (error: unknown, fallback: string) => toApiErrorResponse(error).message || fallback;

/**
 * The account's ways of signing in: the email and password, and the providers linked to it.
 * Each can be changed or removed; providers not yet linked can be added. Removing one keeps the
 * sessions open, and offers to end the others.
 */
export function AuthMethodsSettings() {
  const { authMethods, refreshUser } = useAuth();
  const [providers, setProviders] = useState<IAuthMethodInfo[] | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [addingEmail, setAddingEmail] = useState(false);
  const [offerSignOut, setOfferSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let active = true;
    api.instance
      .getLocalDetails()
      .then((response) => {
        if (active) setProviders(response.instanceDetails.authMethods);
      })
      .catch(() => {
        if (active) setProviders([]);
      });
    return () => {
      active = false;
    };
  }, []);

  const methods: IAuthMethod[] = authMethods ?? [];
  const hasPassword = methods.some((method) => method.method === "email");
  const emailOffered = !!providers?.some((provider) => provider.name === "email" && provider.enabled);
  const linked = new Set(methods.map((method) => method.method));
  const linkable = (providers ?? []).filter(
    (provider) => provider.name !== "email" && provider.enabled && !linked.has(provider.name),
  );

  const close = () => setPanel(null);

  const signOutOthers = async () => {
    setSigningOut(true);
    try {
      const response = await api.auth.revokeOtherSignIns();
      toast.success(
        response.revoked === 1
          ? "1 other session was signed out."
          : `${response.revoked} other sessions were signed out.`,
      );
      setOfferSignOut(false);
    } catch (error) {
      toast.error(messageOf(error, "The other sessions could not be signed out."));
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="space-y-4">
      <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Authentication Methods</h3>

      {methods.length === 0 ? (
        <div className="bg-foreground/5 p-4 rounded-lg border border-foreground/5">
          <p className="text-foreground/60 text-sm">No authentication methods configured</p>
        </div>
      ) : null}

      {methods.map((method) => {
        const isEmail = method.method === "email";
        const title = isEmail ? "Email Address" : titleCase(method.method);
        const label = method.label ?? method.methodIdent;
        const removing = panel?.kind === "remove" && panel.id === method.id;
        return (
          <div key={method.id} className="bg-foreground/5 p-4 rounded-lg border border-foreground/5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <h4 className="text-foreground font-medium">{title}</h4>
                <p className="truncate text-foreground/50 text-sm">{label || "Connected"}</p>
                {isEmail && method.emailVerified === false ? (
                  <p className="text-xs text-amber-300">Not verified yet</p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {isEmail ? (
                  <>
                    <TextAction
                      expanded={panel?.kind === "password"}
                      onClick={() => setPanel(panel?.kind === "password" ? null : { kind: "password" })}>
                      change password
                    </TextAction>
                    <TextAction
                      expanded={panel?.kind === "email"}
                      onClick={() => setPanel(panel?.kind === "email" ? null : { kind: "email" })}>
                      change email
                    </TextAction>
                  </>
                ) : null}
                <button
                  type="button"
                  aria-expanded={removing}
                  disabled={!method.removable && !removing}
                  title={
                    method.removable
                      ? undefined
                      : "Keep at least one sign-in method on your account to remove this one."
                  }
                  onClick={() => setPanel(removing ? null : { kind: "remove", id: method.id })}
                  className="text-red-400 hover:text-red-300 disabled:text-red-400/30 bg-red-400/10 hover:bg-red-400/20 disabled:bg-transparent px-2 py-1 rounded text-xs transition-colors">
                  remove
                </button>
              </div>
            </div>

            {isEmail && panel?.kind === "password" ? (
              <ChangePasswordForm email={method.methodIdent} onCancel={close} />
            ) : null}
            {isEmail && panel?.kind === "email" ? (
              <ChangeEmailForm currentEmail={method.methodIdent} onCancel={close} />
            ) : null}
            {removing ? (
              <RemoveForm
                method={method}
                hasPassword={hasPassword}
                onCancel={close}
                onRemoved={() => {
                  setPanel(null);
                  setOfferSignOut(true);
                }}
                refreshUser={refreshUser}
              />
            ) : null}
          </div>
        );
      })}

      {emailOffered && !hasPassword ? (
        addingEmail ? (
          <AddEmailForm onCancel={() => setAddingEmail(false)} />
        ) : (
          <Button type="button" variant="outline" onClick={() => setAddingEmail(true)}>
            Add email and password
          </Button>
        )
      ) : null}

      {linkable.length > 0 ? (
        <div className="space-y-3">
          <h4 className="text-foreground/80 text-sm font-medium">Link another sign-in method</h4>
          {linkable.map((provider) => {
            const linking = panel?.kind === "link" && panel.provider === provider.name;
            return (
              <div key={provider.name} className="space-y-3">
                <TextAction
                  expanded={linking}
                  onClick={() => setPanel(linking ? null : { kind: "link", provider: provider.name })}>
                  Link {titleCase(provider.name)}
                </TextAction>
                {linking ? (
                  <LinkForm
                    provider={provider.name}
                    hasPassword={hasPassword}
                    refreshUser={refreshUser}
                    onCancel={close}
                    onLinked={close}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {offerSignOut ? (
        <div role="status" className="rounded-lg border border-foreground/10 bg-foreground/5 p-4 space-y-3">
          <p className="text-sm text-foreground/70">
            Removing a sign-in method leaves your other sessions active. End them now if you want to be sure only this
            device stays signed in.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="destructive" disabled={signingOut} onClick={() => void signOutOthers()}>
              Sign out other sessions
            </Button>
            <Button type="button" variant="ghost" onClick={() => setOfferSignOut(false)}>
              Keep them
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function TextAction({ expanded, onClick, children }: { expanded: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onClick}
      className="text-foreground/70 hover:text-foreground bg-foreground/5 hover:bg-foreground/10 px-2 py-1 rounded text-xs transition-colors">
      {children}
    </button>
  );
}

/** Asks for the new address and the current password. The address changes only once the link sent there is opened. */
function ChangeEmailForm({ currentEmail, onCancel }: { currentEmail: string; onCancel: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const address = email.trim();
    setBusy(true);
    setError(null);
    try {
      await api.auth.requestEmailChange(address, password);
      setSentTo(address);
    } catch (requestError) {
      setError(messageOf(requestError, "The change could not be requested. Try again."));
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <div role="status" className="space-y-3">
        <p className="text-sm text-foreground/70">
          We sent a confirmation link to {sentTo}. Your address stays {currentEmail} until you open it. Opening it signs
          out every device, including this one.
        </p>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Done
        </Button>
      </div>
    );
  }

  return (
    <form className="space-y-3" onSubmit={(event) => void submit(event)}>
      <label htmlFor="change-email-address" className="block text-sm font-medium text-foreground">
        New email address
      </label>
      <Input
        id="change-email-address"
        type="email"
        autoComplete="email"
        required
        value={email}
        disabled={busy}
        onChange={(event) => setEmail(event.target.value)}
      />
      <label htmlFor="change-email-password" className="block text-sm font-medium text-foreground">
        Current password
      </label>
      <Input
        id="change-email-password"
        type="password"
        autoComplete="current-password"
        required
        value={password}
        disabled={busy}
        onChange={(event) => setPassword(event.target.value)}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !email.trim() || !password}>
          {busy ? "Sending..." : "Send confirmation link"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Adds an email and password to an account that signs in only with providers. The link confirms the address. */
function AddEmailForm({ onCancel }: { onCancel: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const address = email.trim();
    setBusy(true);
    setError(null);
    try {
      await api.auth.requestAddEmail(address, password);
      setSentTo(address);
    } catch (requestError) {
      setError(messageOf(requestError, "The email sign-in could not be added. Try again."));
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <div role="status" className="space-y-3">
        <p className="text-sm text-foreground/70">
          We sent a link to {sentTo}. Open it to finish adding the email sign-in. Refresh this page afterwards to see
          it.
        </p>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Done
        </Button>
      </div>
    );
  }

  return (
    <form
      className="space-y-3 rounded-lg border border-foreground/10 bg-foreground/5 p-4"
      onSubmit={(event) => void submit(event)}>
      <div className="flex items-center">
        <h4 className="text-foreground font-medium">Add email and password</h4>
        <InfoHint>
          Sign in to this account with an email address and password too. We'll confirm the address first.
        </InfoHint>
      </div>
      <label htmlFor="add-email-address" className="block text-sm font-medium text-foreground">
        Email address
      </label>
      <Input
        id="add-email-address"
        type="email"
        autoComplete="email"
        required
        value={email}
        disabled={busy}
        onChange={(event) => setEmail(event.target.value)}
      />
      <label htmlFor="add-email-password" className="block text-sm font-medium text-foreground">
        New password
      </label>
      <Input
        id="add-email-password"
        type="password"
        autoComplete="new-password"
        required
        minLength={MIN_PASSWORD_LENGTH}
        value={password}
        disabled={busy}
        onChange={(event) => setPassword(event.target.value)}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !email.trim() || password.length < MIN_PASSWORD_LENGTH}>
          {busy ? "Sending..." : "Send confirmation link"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Confirms removing a method. Needs the password when the account has one, and never removes the last usable method. */
function RemoveForm({
  method,
  hasPassword,
  onCancel,
  onRemoved,
  refreshUser,
}: {
  method: IAuthMethod;
  hasPassword: boolean;
  onCancel: () => void;
  onRemoved: () => void;
  refreshUser: () => Promise<void>;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = method.label ?? method.methodIdent;
  const title = method.method === "email" ? "email sign-in" : titleCase(method.method);

  const remove = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.auth.removeAuthMethod(method.id, hasPassword ? password : undefined);
      await refreshUser();
      toast.success(`${title} removed from your account.`);
      onRemoved();
    } catch (removeError) {
      setError(messageOf(removeError, "That sign-in method could not be removed. Try again."));
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-3 rounded-lg border border-red-400/20 bg-red-400/5 p-4"
      onSubmit={(event) => void remove(event)}>
      <p className="text-sm text-foreground/70">
        Remove {title} {label ? `(${label})` : ""}? You'll still be able to sign in with your other methods, and your
        sessions stay active.
      </p>
      {hasPassword ? (
        <>
          <label htmlFor={`remove-method-${method.id}`} className="block text-sm font-medium text-foreground">
            Current password
          </label>
          <Input
            id={`remove-method-${method.id}`}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
          />
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive" disabled={busy || (hasPassword && !password)}>
          {busy ? "Removing..." : "Remove"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * Links a provider to this account. The web opens the provider in a popup; the desktop app
 * opens the system browser and waits for it to report back. Nothing here signs anyone in.
 */
function LinkForm({
  provider,
  hasPassword,
  refreshUser,
  onCancel,
  onLinked,
}: {
  provider: string;
  hasPassword: boolean;
  refreshUser: () => Promise<void>;
  onCancel: () => void;
  onLinked: () => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelWait = useRef<(() => void) | null>(null);
  const title = titleCase(provider);

  useEffect(() => () => cancelWait.current?.(), []);

  const linked = async () => {
    await refreshUser();
    toast.success(`${title} linked to your account.`);
    onLinked();
  };

  const link = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const currentPassword = hasPassword ? password : undefined;
    try {
      if (electronAPI.isElectron()) {
        // the provider refuses embedded browsers, so the sign-in happens in the system browser
        const verifier = createHandoffVerifier();
        const { authUrl } = await api.auth.startOAuthLink(provider, {
          currentPassword,
          handoffChallenge: await handoffChallenge(verifier),
        });
        // Electron hands this to the system browser and reports no window back
        window.open(authUrl, "_blank");
        const handoff = awaitHandoff(verifier, (value) => api.auth.pollOAuthLink(provider, value));
        cancelWait.current = handoff.cancel;
        setWaiting(true);
        const outcome = await handoff.outcome;
        cancelWait.current = null;
        setWaiting(false);
        if (outcome.status === "completed") return await linked();
        if (outcome.status === "failed") setError(outcome.message);
        else if (outcome.status === "timed-out") setError(`${title} sign-in timed out. Try again.`);
        return;
      }

      const { authUrl } = await api.auth.startOAuthLink(provider, { currentPassword });
      const popup = openOAuthPopup({
        authUrl,
        provider,
        callbackOrigin: new URL(resolvePublicAppUrl()).origin,
      });
      cancelWait.current = popup.cancel;
      const result = await popup.outcome;
      cancelWait.current = null;
      if (result.status === "authorized") {
        await api.auth.completeOAuthLink(result.provider, result.state, result.code);
        return await linked();
      }
      if (result.status === "failed") setError(result.message);
      else if (result.status === "blocked")
        setError("Your browser blocked the sign-in window. Allow pop-ups for this site, then try again.");
    } catch (linkError) {
      setError(messageOf(linkError, `${title} could not be linked. Try again.`));
    } finally {
      setBusy(false);
      setWaiting(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-foreground/10 bg-foreground/5 p-4">
      {hasPassword ? (
        <>
          <label htmlFor={`link-${provider}-password`} className="block text-sm font-medium text-foreground">
            Current password
          </label>
          <Input
            id={`link-${provider}-password`}
            type="password"
            autoComplete="current-password"
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
          />
        </>
      ) : null}
      {waiting ? <p className="text-sm text-foreground/60">Waiting for {title} in your browser…</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || (hasPassword && !password)} onClick={() => void link()}>
          {busy ? "Waiting..." : `Continue with ${title}`}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            cancelWait.current?.();
            onCancel();
          }}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
