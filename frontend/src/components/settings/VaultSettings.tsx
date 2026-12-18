import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  api,
  createVault,
  changeVaultPassword,
  toApiErrorResponse,
  VAULT_PASSWORD_MIN_LENGTH,
  VAULT_PASSWORD_MAX_LENGTH,
  vaultFingerprint,
  type IUserVault,
  type IVaultPublicKeys,
  type IVaultWrite,
} from "@refract-chat/sdk";
import { useAuth } from "../../contexts/AuthContext";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ConfirmDialog } from "../ConfirmDialog";

export function VaultSettings() {
  const { user } = useAuth();
  // keyed on the person, not the session token, which renews while a recovery phrase may be on screen
  return user ? <VaultPanel key={user.guid} userGuid={user.guid} /> : null;
}

function VaultPanel({ userGuid }: { userGuid: string }) {
  const [vault, setVault] = useState<IUserVault | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [mode, setMode] = useState<"password" | "recovery">("password");
  const [secret, setSecret] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState<{ vault: IVaultWrite; recoveryPhrase: string } | null>(null);
  const [savedPhrase, setSavedPhrase] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const mounted = useRef(true);
  // Never persist passwords, the phrase or decrypted keys to browser storage.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = async () => {
    setLoading(true);
    setLoadFailed(false);
    setError("");
    try {
      const response = await api.vault.get();
      if (mounted.current) setVault(response.vault);
    } catch {
      if (mounted.current) {
        setLoadFailed(true);
        setError("Could not load your vault. Try again.");
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  };
  useEffect(() => {
    void reload();
  }, []);

  const resetInputs = () => {
    setSecret("");
    setPassword("");
    setConfirmation("");
  };
  const report = (cause: unknown) => {
    const apiError = toApiErrorResponse(cause);
    setError(cause instanceof Error ? cause.message : apiError.message || "Could not save your vault.");
    if (apiError.code === "vault_conflict") setLoadFailed(true);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setMessage("");

    if (password !== confirmation) {
      setError("The new vault passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      if (!vault) {
        const result = await createVault(userGuid, password);
        if (!mounted.current) return;
        setPending(result);
        setSavedPhrase(false);
        setCopyStatus("");
      } else {
        const changed = await changeVaultPassword(vault, userGuid, secret, password, mode === "recovery");
        if (!mounted.current) return;
        const response = await api.vault.update(changed);
        if (!mounted.current) return;
        setVault(response.vault);
        setMessage(
          mode === "recovery"
            ? "Vault recovered. Use your new vault password to unlock it."
            : "Vault password changed. Your recovery phrase still works.",
        );
      }
      resetInputs();
    } catch (cause) {
      if (mounted.current) report(cause);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const save = async () => {
    if (!pending || !savedPhrase || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await api.vault.create(pending.vault);
      if (!mounted.current) return;
      setVault(response.vault);
      setPending(null);
      setSavedPhrase(false);
      setMessage("Vault created. Keep your recovery phrase somewhere safe.");
    } catch (cause) {
      if (mounted.current) report(cause);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const copyRecoveryPhrase = async () => {
    if (!pending) return;
    try {
      await navigator.clipboard.writeText(pending.recoveryPhrase);
      if (mounted.current) setCopyStatus("Recovery phrase copied.");
    } catch {
      if (mounted.current) setCopyStatus("Could not access the clipboard. Use Copy manually below.");
    }
  };

  const deleteVault = async () => {
    setBusy(true);
    setError("");
    try {
      await api.vault.delete();
      if (mounted.current) {
        setVault(null);
        setMessage("Vault deleted.");
      }
    } catch (cause) {
      if (mounted.current) report(cause);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <section className="space-y-5" aria-label="Vault settings">
      <p className="text-sm text-muted-foreground">
        Your vault holds your private encryption and signing keys. Messages are not end-to-end encrypted yet.
      </p>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {loading ? (
        <p role="status">Loading your vault…</p>
      ) : loadFailed ? (
        <Button
          onClick={() => {
            setPending(null);
            resetInputs();
            void reload();
          }}>
          Reload vault
        </Button>
      ) : pending ? (
        <div className="rounded-lg border border-border bg-card p-4 space-y-4">
          <h3 className="font-semibold">Save your recovery phrase</h3>
          <p className="text-sm text-muted-foreground">
            Write these 24 words down in order and store them somewhere safe. Anyone with this phrase and a copy of your
            encrypted backup can unlock your vault. It cannot sign in to or recover your account. We cannot show it
            again after you save.
          </p>
          <ol
            aria-label="Recovery phrase"
            className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-sm select-text">
            {pending.recoveryPhrase.split(" ").map((word, index) => (
              <li key={index} className="rounded bg-muted p-2">
                <span className="text-muted-foreground">{index + 1}.</span> {word}
              </li>
            ))}
          </ol>
          <Button variant="outline" onClick={() => void copyRecoveryPhrase()}>
            Copy recovery phrase
          </Button>
          {copyStatus && (
            <p role="status" className="text-sm">
              {copyStatus}
            </p>
          )}
          <details className="text-sm">
            <summary className="cursor-pointer">Copy manually</summary>
            <textarea
              aria-label="Recovery phrase text"
              readOnly
              value={pending.recoveryPhrase}
              onFocus={(event) => event.currentTarget.select()}
              spellCheck={false}
              rows={4}
              className="mt-2 w-full rounded-md border border-input bg-transparent p-3 font-mono"
            />
          </details>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={savedPhrase}
              onChange={(e) => setSavedPhrase(e.target.checked)}
              disabled={busy}
            />
            I have saved my recovery phrase somewhere safe.
          </label>
          <div className="flex gap-2">
            <Button disabled={!savedPhrase || busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save vault"}
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setPending(null);
                setSavedPhrase(false);
              }}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          {vault ? (
            <div className="space-y-3 rounded-lg border border-border bg-card p-4">
              <h3 className="font-semibold">Your vault is set up</h3>
              <p className="text-sm text-muted-foreground">
                Your private keys are stored encrypted, with a separate recovery backup.
              </p>
              <details className="text-sm">
                <summary className="cursor-pointer">Public keys</summary>
                <dl className="space-y-2 mt-3">
                  <dt>Fingerprint</dt>
                  <KeyFingerprint publicKeys={vault.publicKeys} />
                  <dt>Algorithms</dt>
                  <dd className="text-muted-foreground">
                    Encryption: X-Wing (ML-KEM-768 + X25519). Signing: Ed25519 + ML-DSA-65.
                  </dd>
                </dl>
              </details>
            </div>
          ) : (
            <p className="text-sm">
              Create a vault with a unique password of at least 12 characters. You will receive a recovery phrase before
              saving.
            </p>
          )}
          {vault && (
            <div className="flex gap-2" aria-label="Vault actions">
              <Button
                variant={mode === "password" ? "default" : "outline"}
                disabled={busy}
                onClick={() => {
                  setMode("password");
                  resetInputs();
                  setError("");
                }}>
                Change vault password
              </Button>
              <Button
                variant={mode === "recovery" ? "default" : "outline"}
                disabled={busy}
                onClick={() => {
                  setMode("recovery");
                  resetInputs();
                  setError("");
                }}>
                Recover vault
              </Button>
            </div>
          )}
          <form onSubmit={submit}>
            <fieldset disabled={busy} className="space-y-4">
              {vault &&
                (mode === "recovery" ? (
                  <label className="block text-sm space-y-2">
                    <span>24-word vault recovery phrase</span>
                    <textarea
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                      required
                      autoComplete="off"
                      spellCheck={false}
                      autoCapitalize="none"
                      rows={3}
                      className="w-full rounded-md border border-input bg-transparent p-3"
                    />
                  </label>
                ) : (
                  <label className="block text-sm space-y-2">
                    <span>Current vault password</span>
                    <Input
                      type="password"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                      required
                      autoComplete="off"
                      maxLength={VAULT_PASSWORD_MAX_LENGTH}
                    />
                  </label>
                ))}
              <label className="block text-sm space-y-2">
                <span>{vault ? "New vault password" : "Vault password"}</span>
                <Input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={VAULT_PASSWORD_MIN_LENGTH}
                  maxLength={VAULT_PASSWORD_MAX_LENGTH}
                  required
                  autoComplete="new-password"
                />
              </label>
              <label className="block text-sm space-y-2">
                <span>Confirm vault password</span>
                <Input
                  type="password"
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                  minLength={VAULT_PASSWORD_MIN_LENGTH}
                  maxLength={VAULT_PASSWORD_MAX_LENGTH}
                  required
                  autoComplete="new-password"
                />
              </label>
              <Button type="submit">
                {busy
                  ? "Working…"
                  : !vault
                    ? "Create vault"
                    : mode === "recovery"
                      ? "Recover with new password"
                      : "Save vault password"}
              </Button>
            </fieldset>
          </form>
          {vault && (
            <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-4">
              <h4 className="font-semibold text-sm text-red-600 mb-2">Danger zone</h4>
              <p className="text-sm text-muted-foreground mb-3">
                Permanently delete your vault and all encrypted data. This cannot be undone.
              </p>
              <Button variant="destructive" disabled={busy} onClick={() => setDeleteDialogOpen(true)}>
                {busy ? "Deleting…" : "Delete vault"}
              </Button>
            </div>
          )}
          <ConfirmDialog
            open={deleteDialogOpen}
            onOpenChange={setDeleteDialogOpen}
            title="Delete vault?"
            description="This will permanently delete your vault and all encrypted data. This cannot be undone."
            confirmText="Delete vault"
            onConfirm={() => void deleteVault()}
          />
        </>
      )}
    </section>
  );
}

/** The keys are several KB, so they're shown by their fingerprint, the same one others compare. */
function KeyFingerprint({ publicKeys }: { publicKeys: IVaultPublicKeys }) {
  const [fingerprint, setFingerprint] = useState("");
  useEffect(() => {
    let active = true;
    void vaultFingerprint(publicKeys).then((value) => {
      if (active) setFingerprint(value);
    });
    return () => {
      active = false;
    };
  }, [publicKeys]);
  return <dd className="font-mono break-all select-text">{fingerprint || "…"}</dd>;
}
