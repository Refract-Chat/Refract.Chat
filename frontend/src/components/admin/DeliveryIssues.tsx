import { useCallback, useEffect, useState } from "react";
import { Send, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { api, isApiErrorResponse, type IAdminFederationIssue } from "@refract-chat/sdk";

import { Button } from "../ui/button";
import { describeRequestAge } from "../../lib/friendRequests";

const STATE_TEXT: Record<IAdminFederationIssue["state"], string> = {
  retrying: "Retrying",
  unavailable: "Waiting for it to be back",
  held: "Waiting for approval",
  failed: "Not delivered",
};

/** When a retrying delivery is tried next, as "in 3 minutes". */
function nextTry(nextAt: number | null): string {
  if (!nextAt) return "";
  const seconds = Math.max(0, Math.round((nextAt - Date.now()) / 1000));
  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const when =
    seconds < 60
      ? relative.format(seconds, "second")
      : seconds < 3600
        ? relative.format(Math.round(seconds / 60), "minute")
        : relative.format(Math.round(seconds / 3600), "hour");
  return ` · next try ${when}`;
}

/** What a row was about, as an admin reads it. */
function describe(issue: IAdminFederationIssue): string {
  if (issue.kind === "message") return `Message #${issue.subjectId}${issue.channelId ? ` in #${issue.channelId}` : ""}`;
  if (issue.kind === "friendship") return `Friend request #${issue.subjectId}`;
  return issue.activityType;
}

/**
 * What was sent to one instance and has a problem: being retried, refused,
 * given up on, or waiting. An admin sends them again or dismisses them, one or all.
 * Problems go by themselves once what they are about arrives.
 */
export function DeliveryIssues({
  instanceId,
  onChanged,
}: {
  instanceId: number;
  onChanged: () => void | Promise<void>;
}) {
  const [issues, setIssues] = useState<IAdminFederationIssue[]>([]);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const listed = await api.admin.getInstanceIssues(instanceId);
      setIssues(listed.issues);
      setTotal(listed.total);
    } catch (error) {
      toast.error(isApiErrorResponse(error) && error.message ? error.message : "Couldn't load delivery problems.");
    }
  }, [instanceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (action: "retry" | "dismiss", keys?: string[]) => {
    setBusy(true);
    try {
      const { count } =
        action === "retry"
          ? await api.admin.retryInstanceIssues(instanceId, keys)
          : await api.admin.dismissInstanceIssues(instanceId, keys);
      toast.success(action === "retry" ? `Sending ${count} again` : `Dismissed ${count}`);
      await load();
      await onChanged();
    } catch (error) {
      toast.error(isApiErrorResponse(error) && error.message ? error.message : "Couldn't do that.");
    } finally {
      setBusy(false);
    }
  };

  if (!issues.length) return <p className="text-xs text-foreground/60">Nothing sent to it has a problem.</p>;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void act("retry")}>
          <Send size={14} aria-hidden /> Send all again
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act("dismiss")}>
          <Trash2 size={14} aria-hidden /> Dismiss all
        </Button>
      </div>
      <ul className="max-h-64 divide-y divide-foreground/10 overflow-y-auto rounded-lg border border-foreground/10">
        {issues.map((issue) => (
          <li key={issue.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs">
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-foreground">
                {describe(issue)}{" "}
                <span className={issue.state === "failed" ? "text-rose-400" : "text-amber-300"}>
                  · {STATE_TEXT[issue.state]}
                </span>
              </p>
              <p className="truncate text-foreground/50" title={issue.message ?? undefined}>
                {issue.message ?? issue.code}
                {` · ${issue.attempts} ${issue.attempts === 1 ? "try" : "tries"}, last ${
                  describeRequestAge(new Date(issue.lastAt).toISOString()) ?? ""
                }${issue.state === "retrying" ? nextTry(issue.nextAt) : ""}`}
              </p>
            </div>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act("retry", [issue.key])}>
              Retry
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act("dismiss", [issue.key])}>
              Dismiss
            </Button>
          </li>
        ))}
      </ul>
      {total > issues.length ? (
        <p className="text-xs text-foreground/60">
          The newest {issues.length} of {total}; &ldquo;all&rdquo; covers every one.
        </p>
      ) : null}
    </div>
  );
}
