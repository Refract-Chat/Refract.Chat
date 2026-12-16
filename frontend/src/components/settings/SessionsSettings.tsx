import { useCallback, useEffect, useState } from "react";
import { api, ClientKind, toApiErrorResponse, type ISignIn } from "@refract-chat/sdk";
import { toast } from "sonner";
import { Laptop, LogOut, Smartphone } from "lucide-react";
import { describeSignIn } from "../../lib/signIns";
import { InfoHint } from "../ui/info-hint";

const failure = (error: unknown, fallback: string) => toast.error(toApiErrorResponse(error).message || fallback);

/**
 * Where this account is signed in. Ending one signs that device out; this device is marked
 * and cannot be ended here (Log out does that).
 */
export function SessionsSettings() {
  const [signIns, setSignIns] = useState<ISignIn[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmingOthers, setConfirmingOthers] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await api.auth.listSignIns();
      setSignIns(response.signIns);
      setLoadError(null);
    } catch (error) {
      setLoadError(toApiErrorResponse(error).message || "Your sessions could not be loaded. Try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const others = signIns?.filter((signIn) => !signIn.current) ?? [];

  const endOthers = async () => {
    setBusy(true);
    try {
      const response = await api.auth.revokeOtherSignIns();
      toast.success(
        response.revoked === 1
          ? "1 other session was signed out."
          : `${response.revoked} other sessions were signed out.`,
      );
      setConfirmingOthers(false);
      await load();
    } catch (error) {
      failure(error, "The other sessions could not be signed out.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div>
        <div className="flex items-center mb-2">
          <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider">Sessions</h3>
          <InfoHint>
            Devices signed in to this account. Signing one out ends that device's access; this device stays signed in.
          </InfoHint>
        </div>
      </div>

      {loadError ? (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      ) : null}

      {signIns === null && !loadError ? <p className="text-sm text-foreground/50">Loading sessions…</p> : null}

      {signIns && signIns.length === 0 ? <p className="text-sm text-foreground/50">No devices are signed in.</p> : null}

      {signIns && signIns.length > 0 ? (
        <ul className="space-y-2">
          {signIns.map((signIn) => (
            <SignInRow key={signIn.id} signIn={signIn} onEnded={load} />
          ))}
        </ul>
      ) : null}

      {others.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 pt-2">
          {confirmingOthers ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void endOthers()}
                className="inline-flex items-center gap-1.5 rounded bg-red-400/20 px-3 py-1.5 text-xs text-red-300 hover:bg-red-400/30 disabled:opacity-50">
                <LogOut size={12} /> Sign out {others.length === 1 ? "the other session" : "all other sessions"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingOthers(false)}
                className="rounded px-3 py-1.5 text-xs text-foreground/60 hover:bg-foreground/10">
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmingOthers(true)}
              className="inline-flex items-center gap-1.5 rounded bg-red-400/10 px-3 py-1.5 text-xs text-red-400 hover:bg-red-400/20 disabled:opacity-50">
              <LogOut size={12} /> Sign out all other sessions
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** One sign-in: its device, when it was made, and how to end it. */
function SignInRow({ signIn, onEnded }: { signIn: ISignIn; onEnded: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const Icon = signIn.clientKind === ClientKind.MOBILE ? Smartphone : Laptop;
  const name = describeSignIn(signIn);

  const end = async () => {
    setBusy(true);
    try {
      await api.auth.revokeSignIn(signIn.id);
      toast.success(`${name} was signed out.`);
      await onEnded();
    } catch (error) {
      failure(error, "That session could not be signed out.");
      setBusy(false);
    }
  };

  return (
    <li className="rounded-lg border border-foreground/10 bg-foreground/5 p-3 space-y-3">
      <div className="flex items-center gap-3">
        <Icon size={20} className="shrink-0 text-foreground/60" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-foreground font-medium">
            {name}
            {signIn.current ? (
              <span className="ml-2 rounded bg-emerald-400/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                This device
              </span>
            ) : null}
          </p>
          <p className="text-xs text-foreground/50">
            {signIn.ip ? `${signIn.ip} · ` : ""}Signed in {new Date(signIn.createdAt).toLocaleString()} · last active{" "}
            {new Date(signIn.lastUsedAt).toLocaleString()}
            {signIn.lastIp ? ` from ${signIn.lastIp}` : ""}
            {signIn.persistent ? " · stays signed in until ended" : ""}
          </p>
        </div>
      </div>

      {!signIn.current ? (
        <div className="flex flex-wrap gap-2">
          {confirming ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void end()}
                className="inline-flex items-center gap-1.5 rounded bg-red-400/20 px-2 py-1 text-xs text-red-300 hover:bg-red-400/30 disabled:opacity-50">
                <LogOut size={12} /> Sign it out
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="rounded px-2 py-1 text-xs text-foreground/60 hover:bg-foreground/10">
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(true)}
              className="inline-flex items-center gap-1.5 rounded bg-red-400/10 px-2 py-1 text-xs text-red-400 hover:bg-red-400/20 disabled:opacity-50">
              <LogOut size={12} /> Sign out
            </button>
          )}
        </div>
      ) : null}
    </li>
  );
}
