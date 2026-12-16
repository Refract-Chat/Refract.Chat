import { useEffect, useState } from "react";
import { displayInstanceDomain, api, toApiErrorResponse, type IInstancePushRelayResponse } from "@refract-chat/sdk";
import { useAuth } from "../contexts/AuthContext";
import { Button } from "./ui/button";
import { InfoHint } from "./ui/info-hint";

const statuses = {
  pending: "Awaiting relay approval",
  approved: "Approved — ready to activate",
  active: "Active",
  denied: "Request denied",
  expired: "Approval expired",
  revoked: "Approval revoked",
};

export function InstancePushRelaySettings() {
  const { instanceRole } = useAuth();
  const [state, setState] = useState<IInstancePushRelayResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (instanceRole !== "ADMIN") return;
    let active = true;
    api.admin.getPushRelay().then(
      (value) => {
        if (active) setState(value);
      },
      (error) => {
        if (active) setError(toApiErrorResponse(error).message!);
      },
    );
    return () => {
      active = false;
    };
  }, [instanceRole]);
  if (instanceRole !== "ADMIN") return null;
  const run = async (operation: () => Promise<IInstancePushRelayResponse>) => {
    setBusy(true);
    setError(null);
    try {
      setState(await operation());
    } catch (error) {
      setError(toApiErrorResponse(error).message!);
    } finally {
      setBusy(false);
    }
  };
  const request = state?.registration;
  const pending = request && ["pending", "approved"].includes(request.status);
  return (
    <section
      className="bg-foreground/5 border border-foreground/10 rounded-lg p-6 space-y-4"
      aria-label="Mobile push relay">
      <div className="flex items-center">
        <h3 className="text-lg font-semibold text-foreground">Mobile push relay</h3>
        <InfoHint>
          Register this instance for mobile push notifications. The relay operator reviews each request and sets its
          expiry and usage limits.
        </InfoHint>
      </div>
      {state ? (
        <>
          <dl className="text-sm space-y-2">
            <div>
              <dt className="text-foreground/60">Relay</dt>
              <dd>{state.relayUrl}</dd>
            </div>
            <div>
              <dt className="text-foreground/60">Instance</dt>
              <dd>{displayInstanceDomain(state.instance)}</dd>
            </div>
            <div>
              <dt className="text-foreground/60">Registration</dt>
              <dd role="status">{request ? statuses[request.status] : "Not registered"}</dd>
            </div>
            {request && (
              <div>
                <dt className="text-foreground/60">Request ID</dt>
                <dd className="break-all font-mono">{request.id}</dd>
              </div>
            )}
            <div>
              <dt className="text-foreground/60">Identity key fingerprint</dt>
              <dd className="break-all font-mono">{state.keyFingerprint}</dd>
            </div>
            {request?.reason && (
              <div>
                <dt className="text-foreground/60">Review note</dt>
                <dd>{request.reason}</dd>
              </div>
            )}
            {request?.expiresAt && (
              <div>
                <dt className="text-foreground/60">Approval expires</dt>
                <dd>{new Date(request.expiresAt).toLocaleString()}</dd>
              </div>
            )}
            {request?.requestsPerMinute != null && (
              <div>
                <dt className="text-foreground/60">Usage limits</dt>
                <dd>
                  {request.requestsPerMinute} requests and {request.devicesPerMinute} target devices per minute
                </dd>
              </div>
            )}
            <div>
              <dt className="text-foreground/60">Server credential</dt>
              <dd>
                {state.credentialConfigured
                  ? `Saved securely · expires ${new Date(state.credentialExpiresAt!).toLocaleString()}`
                  : "No active credential saved"}
              </dd>
            </div>
          </dl>
          <p className="text-sm text-foreground/60">
            After approval, check status to activate. Credentials are saved privately on this server.
          </p>
        </>
      ) : (
        !error && <p role="status">Loading relay settings…</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <div className="flex gap-3 flex-wrap">
        <Button disabled={busy || !state || !!pending} onClick={() => void run(() => api.admin.registerPushRelay())}>
          {request ? "Request new approval" : "Register for pushes"}
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void run(() => (state ? api.admin.checkPushRelay() : api.admin.getPushRelay()))}>
          {busy ? "Working…" : "Check status"}
        </Button>
      </div>
    </section>
  );
}
