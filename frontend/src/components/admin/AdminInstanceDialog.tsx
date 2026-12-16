import { useEffect, useState } from "react";
import { Eraser, Globe, KeyRound, RefreshCw, Send, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import {
  displayInstanceDomain,
  api,
  isApiErrorResponse,
  type IAdminFederatedInstance,
  type IAdminFederatedInstanceResponse,
  type IFederationHeldDecision,
} from "@refract-chat/sdk";

import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "../ui/glass-modal";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ConfirmDialog";
import { Fact } from "./AdminUserDialog";
import { OptionSelect, type SelectOption } from "./OptionSelect";
import { PolicyPill, TrustPill } from "./UserPills";
import { describeRequestAge } from "../../lib/friendRequests";
import { DeliveryIssues } from "./DeliveryIssues";

const errorMessage = (error: unknown, fallback: string) =>
  isApiErrorResponse(error) && error.message ? error.message : fallback;

/** how long ago, or "Never" */
const ago = (ms: number | null) =>
  ms === null ? "Never" : (describeRequestAge(new Date(ms).toISOString()) ?? new Date(ms).toLocaleString());

const HELD_OPTIONS: SelectOption<IFederationHeldDecision>[] = [
  { value: "process", label: "Apply them" },
  { value: "discard", label: "Throw them away" },
];

const POLICY_TEXT: Record<IAdminFederatedInstance["policy"], string> = {
  allowed: "Allowed",
  blocked: "Blocked",
  not_allowed: "Not allowed",
};

type Action = "approve" | "reject" | "acceptKey" | "rejectKey" | "check" | "wipe";

function KeyLine({ label, fingerprint, when }: { label: string; fingerprint: string | null; when?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <span className="text-xs text-foreground/60">{label}</span>
      <span className="font-mono text-sm text-foreground">{fingerprint ?? "None yet"}</span>
      {when ? <span className="basis-full text-right text-[11px] text-foreground/50">{when}</span> : null}
    </div>
  );
}

/**
 * An instance admin's view of one other instance: whether we talk to it, the
 * key it signs with, what we hold that it owns, and the decisions waiting on
 * an admin. The config's allow and block lists are only shown; they are
 * changed in the config.
 */
export function AdminInstanceDialog({
  instance,
  ownFingerprint,
  onOpenChange,
  onUpdated,
  onWiped,
  onIssuesChanged,
  onShowUsers,
}: {
  instance: IAdminFederatedInstance | null;
  /** this instance's own key, for comparing with what the other admin reads out */
  ownFingerprint: string | null;
  onOpenChange: (open: boolean) => void;
  onUpdated: (instance: IAdminFederatedInstance) => void | Promise<void>;
  /** the instance is gone once wiped; the list should be read again */
  onWiped: () => void | Promise<void>;
  /** delivery problems were retried or dismissed: the counts should be read again */
  onIssuesChanged: () => void | Promise<void>;
  /** lists the accounts we hold from it on the Users page */
  onShowUsers?: (domain: string) => void;
}) {
  const [held, setHeld] = useState<IFederationHeldDecision>("process");
  const [running, setRunning] = useState<Action | null>(null);
  const [confirming, setConfirming] = useState<"reject" | "rejectKey" | "wipe" | null>(null);

  useEffect(() => {
    setHeld("process");
    setConfirming(null);
  }, [instance?.id]);

  if (!instance) return null;

  const busy = running !== null;
  // a rejected instance can be let in again, as one waiting can
  const waiting = instance.trust !== "approved";
  const newKey = instance.pendingKey;
  const name = displayInstanceDomain(instance.domain);

  const run = async (action: Action, call: () => Promise<IAdminFederatedInstanceResponse>, done: string) => {
    setRunning(action);
    try {
      const { instance: updated } = await call();
      await onUpdated(updated);
      toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error, "Couldn't update this instance."));
    } finally {
      setRunning(null);
    }
  };

  const approve = () => run("approve", () => api.admin.approveInstance(instance.id, held), `${name} is approved`);
  const reject = () => run("reject", () => api.admin.rejectInstance(instance.id), `${name} is rejected`);
  const acceptKey = () =>
    run("acceptKey", () => api.admin.acceptInstanceKey(instance.id, held), `Pinned ${name}'s new key`);
  const rejectKey = () => run("rejectKey", () => api.admin.rejectInstanceKey(instance.id), `Refused ${name}'s new key`);
  const check = () => run("check", () => api.admin.checkInstance(instance.id), `Checked ${name}`);
  const wipe = async () => {
    setRunning("wipe");
    try {
      const { wiped } = await api.admin.wipeInstance(instance.id);
      toast.success(
        `Wiped ${name}: ${wiped.users} users, ${wiped.servers} servers, ${wiped.conversations} conversations and ${wiped.messages} messages`,
      );
      onOpenChange(false);
      await onWiped();
    } catch (error) {
      toast.error(errorMessage(error, "Couldn't wipe this instance."));
    } finally {
      setRunning(null);
    }
  };

  const heldChoice =
    instance.held > 0 ? (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-foreground/80">
          {instance.held} {instance.held === 1 ? "event" : "events"} it sent while waiting:
        </span>
        <OptionSelect
          label="What to do with the events it sent while waiting"
          value={held}
          options={HELD_OPTIONS}
          disabled={busy}
          onChange={setHeld}
          className="h-8"
        />
      </div>
    ) : null;

  return (
    <GlassModal open onOpenChange={(open) => !open && !busy && onOpenChange(false)}>
      <GlassModalContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[620px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="flex items-center gap-3 text-foreground">
            <Globe size={20} aria-hidden="true" className="shrink-0 text-violet-300" />
            <span className="min-w-0 break-words">{name}</span>
          </GlassModalTitle>
          <GlassModalDescription>
            Another instance. Its people and servers are managed there; here you decide whether this instance talks to
            it.
          </GlassModalDescription>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <TrustPill instance={instance} />
            <PolicyPill policy={instance.policy} />
            {instance.status === "unavailable" ? (
              <span className="text-xs text-red-400">Unreachable since {ago(instance.unavailableSince)}</span>
            ) : null}
          </div>
        </GlassModalHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Fact label="Users">
              {instance.copies.users > 0 && onShowUsers ? (
                <button
                  type="button"
                  className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
                  aria-label={`Show the ${instance.copies.users} users from ${name}`}
                  onClick={() => {
                    onOpenChange(false);
                    onShowUsers(instance.domain);
                  }}>
                  {instance.copies.users}
                </button>
              ) : (
                instance.copies.users
              )}
            </Fact>
            <Fact label="Servers">{instance.copies.servers}</Fact>
            <Fact label="Conversations">{instance.copies.conversations}</Fact>
            <Fact label="Last heard from">{ago(instance.lastSeenAt)}</Fact>
            <Fact label="Last failure" warn={instance.lastErrorAt !== null}>
              {ago(instance.lastErrorAt)}
            </Fact>
            <Fact label="Config lists">{POLICY_TEXT[instance.policy]}</Fact>
            <Fact label="Held from it" warn={instance.held > 0}>
              {instance.held}
            </Fact>
            <Fact label="Waiting to send" warn={instance.undelivered > 0}>
              {instance.undelivered}
            </Fact>
          </div>
          {instance.policy !== "allowed" ? (
            <p className="text-xs text-foreground/60">
              {instance.policy === "blocked"
                ? "The config's block list names this instance, so nothing is taken from it or sent to it whatever is decided here."
                : "The config's allow list doesn't name this instance, so nothing is taken from it or sent to it whatever is decided here."}{" "}
              The lists are set under Config → Federation.
            </p>
          ) : null}

          <section className="space-y-2 border-t border-foreground/10 pt-4">
            <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <KeyRound size={14} aria-hidden="true" /> Signing key
            </h3>
            <div className="space-y-1.5 rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2">
              <KeyLine
                label="Pinned"
                fingerprint={instance.keyFingerprint}
                when={instance.keyPinnedAt ? `pinned ${ago(instance.keyPinnedAt)}` : undefined}
              />
              {newKey ? (
                <KeyLine
                  label="New, waiting"
                  fingerprint={newKey.fingerprint}
                  when={newKey.seenAt ? `first shown ${ago(newKey.seenAt)}` : undefined}
                />
              ) : null}
              <KeyLine label="This instance's own" fingerprint={ownFingerprint} />
            </div>
            {instance.showsRefusedKey ? (
              <p className="flex items-start gap-1.5 text-xs text-red-400">
                <TriangleAlert size={14} aria-hidden="true" className="mt-px shrink-0" />
                It shows a key an admin refused. Nothing is sent to it until it shows the pinned key again.
              </p>
            ) : null}
            {newKey ? (
              <p className="text-xs text-foreground/60">
                Check the new fingerprint with {name}'s admin before accepting it. Until then, what it signs with the
                new key is held, and what we send it waits.
              </p>
            ) : null}
          </section>

          {waiting || newKey ? (
            <section className="space-y-3 border-t border-foreground/10 pt-4">
              {heldChoice}
              {waiting ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button disabled={busy} onClick={() => void approve()}>
                    {running === "approve"
                      ? "Approving..."
                      : instance.trust === "rejected"
                        ? "Approve again"
                        : "Approve"}
                  </Button>
                  {instance.trust === "pending" ? (
                    <Button
                      variant="outline"
                      className="border-red-600/50 text-red-400 hover:bg-red-900/30 hover:text-red-300"
                      disabled={busy}
                      onClick={() => setConfirming("reject")}>
                      {running === "reject" ? "Rejecting..." : "Reject"}
                    </Button>
                  ) : (
                    <span className="text-xs text-foreground/60">
                      Rejected: nothing is taken from it or sent to it.
                    </span>
                  )}
                </div>
              ) : null}
              {newKey ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button disabled={busy} onClick={() => void acceptKey()}>
                    {running === "acceptKey" ? "Accepting..." : "Accept new key"}
                  </Button>
                  <Button
                    variant="outline"
                    className="border-red-600/50 text-red-400 hover:bg-red-900/30 hover:text-red-300"
                    disabled={busy}
                    onClick={() => setConfirming("rejectKey")}>
                    {running === "rejectKey" ? "Refusing..." : "Refuse new key"}
                  </Button>
                </div>
              ) : null}
            </section>
          ) : null}

          <section className="space-y-2 border-t border-foreground/10 pt-4">
            <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <Send size={14} aria-hidden="true" /> Delivery problems
            </h3>
            <DeliveryIssues key={instance.id} instanceId={instance.id} onChanged={onIssuesChanged} />
          </section>

          <section className="space-y-2 border-t border-foreground/10 pt-4">
            <p className="text-xs text-foreground/60">
              Wiping forgets this instance: copies of its people, servers and conversations, what its people did here,
              and its pinned key. If it gets in touch again, it federates from scratch, as it did the first time.
            </p>
            <Button
              variant="outline"
              className="border-red-600/50 text-red-400 hover:bg-red-900/30 hover:text-red-300"
              disabled={busy}
              onClick={() => setConfirming("wipe")}>
              <Eraser size={14} aria-hidden="true" />
              {running === "wipe" ? "Wiping..." : "Wipe instance data"}
            </Button>
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="outline"
            disabled={busy || instance.policy !== "allowed"}
            title="Read its well-known file now; if it answers, what waits for it is sent"
            onClick={() => void check()}>
            <RefreshCw size={14} className={running === "check" ? "animate-spin" : undefined} />
            {running === "check" ? "Checking..." : "Check now"}
          </Button>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Done
          </Button>
        </div>

        <ConfirmDialog
          open={confirming === "reject"}
          onOpenChange={(open) => !open && setConfirming(null)}
          title={`Reject ${name}?`}
          description={`Nothing more is taken from it or sent to it, and the ${instance.held} held and ${instance.undelivered} waiting events are thrown away.`}
          confirmText="Reject"
          onConfirm={() => void reject()}
        />
        <ConfirmDialog
          open={confirming === "rejectKey"}
          onOpenChange={(open) => !open && setConfirming(null)}
          title={`Refuse ${name}'s new key?`}
          description="What it signed with that key is thrown away, and nothing is sent to it until it shows the pinned key again."
          confirmText="Refuse key"
          onConfirm={() => void rejectKey()}
        />
        <ConfirmDialog
          open={confirming === "wipe"}
          onOpenChange={(open) => !open && setConfirming(null)}
          title={`Wipe everything from ${name}?`}
          description={`Its ${instance.copies.users} users, ${instance.copies.servers} servers and ${instance.copies.conversations} conversations are deleted here, with every message its people wrote on this instance, and its pinned key is forgotten. This can't be undone.`}
          confirmText="Wipe"
          confirmPhrase={instance.domain}
          onConfirm={() => void wipe()}
        />
      </GlassModalContent>
    </GlassModal>
  );
}
