import { useEffect, useState } from "react";
import { ChartBar, ChartPie, Circle, CircleCheck, Loader2, Vote } from "lucide-react";
import { toast } from "sonner";
import {
  api,
  isPollOpen,
  toApiErrorResponse,
  type IMessage,
  type IMessagePoll,
  type PollChartType,
} from "@refract-chat/sdk";

import { Button } from "../ui/button";
import { cn } from "../ui/utils";
import { ConfirmDialog } from "../ConfirmDialog";
import { MessageContent } from "../MessageContent";
import { PollResultsChart } from "./PollResultsChart";
import { messageActions } from "../../lib/messageActions";
import { useEmojiPacks } from "../../hooks/useEmojiPacks";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { describeTimeLeft } from "../../lib/polls";

// the countdown reads in minutes at its finest, so this is often enough to
// keep it right and to close the poll within moments of its end
const CLOCK_TICK_MS = 30_000;

/** the current time, kept fresh while a poll is open and stopped once it has ended */
function usePollClock(endsAt: string): number {
  const [now, setNow] = useState(() => Date.now());

  // a new end time - the poll was just ended early - is measured against the
  // time now, not the last tick, which may be half a minute old
  useEffect(() => setNow(Date.now()), [endsAt]);

  useEffect(() => {
    const remaining = Date.parse(endsAt) - now;
    if (!(remaining > 0)) return;
    // wake just after the end if that comes first, rather than up to a tick late
    const timeout = setTimeout(() => setNow(Date.now()), Math.min(remaining + 50, CLOCK_TICK_MS));
    return () => clearTimeout(timeout);
  }, [endsAt, now]);

  return now;
}

const countLabel = (poll: IMessagePoll) => {
  const count = poll.totalVoters;
  if (count === 0) return "No votes yet";
  // with several answers each, votes outnumber the people who cast them
  if (poll.allowMultiple) return `${count} ${count === 1 ? "voter" : "voters"}`;
  return `${count} ${count === 1 ? "vote" : "votes"}`;
};

function ChartToggle({ value, onChange }: { value: PollChartType; onChange: (value: PollChartType) => void }) {
  const options = [
    { value: "bar" as const, label: "Bar chart", Icon: ChartBar },
    { value: "pie" as const, label: "Pie chart", Icon: ChartPie },
  ];
  return (
    <div className="inline-flex rounded-md border border-foreground/10 p-0.5" role="group" aria-label="Chart type">
      {options.map(({ value: option, label, Icon }) => (
        <button
          key={option}
          type="button"
          aria-pressed={value === option}
          title={label}
          aria-label={label}
          onClick={() => onChange(option)}
          className={cn(
            "rounded-[5px] p-1 text-foreground/50 transition-colors hover:text-foreground",
            value === option && "bg-foreground/10 text-foreground",
          )}>
          <Icon size={14} />
        </button>
      ))}
    </div>
  );
}

/**
 * The card a poll message shows instead of its text.
 *
 * People pick one answer (radio buttons) or several (checkboxes) and vote.
 * Results stay out of sight until you have voted, so they don't sway the
 * vote; after that, and for the poll's creator, "View results" draws them as
 * the chart the creator chose, which a viewer can switch. Once voting closes
 * the results are all that is left, with the winner picked out.
 */
export function PollCard({
  message,
  poll,
  canVote,
  canEnd,
}: {
  message: IMessage;
  poll: IMessagePoll;
  // add_reactions here; voting is refused without it
  canVote: boolean;
  // its creator, or someone who can delete others' messages
  canEnd: boolean;
}) {
  const applyMessagePoll = messageActions.applyPoll;
  const { customEmojiByName } = useEmojiPacks();
  const currentUser = useCurrentUser();
  const now = usePollClock(poll.endsAt);
  const open = isPollOpen(poll, now);

  const myChoices = poll.options.filter((option) => option.me).map((option) => option.id);
  const hasVoted = myChoices.length > 0;
  const isCreator = currentUser?.id === poll.createdBy;

  const [changing, setChanging] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [chartType, setChartType] = useState<PollChartType>(poll.chartType);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState<"vote" | "end" | null>(null);
  const [confirmingEnd, setConfirmingEnd] = useState(false);

  const view: "vote" | "voted" | "results" =
    !open || showResults ? "results" : hasVoted && !changing ? "voted" : "vote";
  // hidden only to keep them from swaying a vote, so anyone who cannot vote may look
  const canViewResults = hasVoted || isCreator || !open || !canVote;

  const toggle = (optionId: number) => {
    if (!poll.allowMultiple) {
      setSelected([optionId]);
      return;
    }
    setSelected((current) =>
      current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId],
    );
  };

  const submitVote = async (optionIds: number[]) => {
    setBusy("vote");
    try {
      const res = await api.message.votePoll(message.channelId, message.id, optionIds);
      applyMessagePoll(message.id, res.poll);
      setChanging(false);
      setSelected([]);
    } catch (error) {
      const { code, message: reason } = toApiErrorResponse(error);
      // this clock ran behind the server's: the poll has ended for everyone
      if (code === "poll_closed") applyMessagePoll(message.id, { ...poll, endsAt: new Date().toISOString() });
      toast.error(reason || "Your vote didn't go through. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const endPoll = async () => {
    setBusy("end");
    try {
      const res = await api.message.endPoll(message.channelId, message.id);
      applyMessagePoll(message.id, res.poll);
    } catch (error) {
      toast.error(toApiErrorResponse(error).message || "Couldn't end the poll. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const startChanging = () => {
    setSelected(myChoices);
    setChanging(true);
  };

  const status = open ? describeTimeLeft(poll.endsAt, now) : "Poll ended";

  return (
    <div
      className="mt-1 w-full max-w-md whitespace-normal rounded-xl border border-foreground/15 bg-foreground/[0.04] p-3"
      data-testid="poll-card">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-foreground/50">
        <Vote size={13} aria-hidden />
        Poll · {poll.allowMultiple ? "Pick one or more" : "Pick one"}
      </p>
      <div className="mt-1 font-semibold text-foreground">
        <MessageContent content={poll.question} customEmojiByName={customEmojiByName} />
      </div>

      <div className="mt-3">
        {view === "results" ? (
          <PollResultsChart poll={poll} chartType={chartType} ended={!open} />
        ) : view === "voted" ? (
          // what you picked, plainly: disabled inputs would grey out the very answer to look for
          <ul className="space-y-1.5" aria-label={poll.question}>
            {poll.options.map((option) => (
              <li
                key={option.id}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm text-foreground/90",
                  option.me ? "border-cyan-400/50 bg-cyan-400/10" : "border-foreground/10",
                )}>
                {option.me ? (
                  <CircleCheck size={16} className="shrink-0 text-cyan-400" aria-hidden />
                ) : (
                  <Circle size={16} className="shrink-0 text-foreground/25" aria-hidden />
                )}
                <span className="[overflow-wrap:anywhere]">{option.text}</span>
                {option.me && <span className="sr-only">(your vote)</span>}
              </li>
            ))}
          </ul>
        ) : (
          <fieldset className="space-y-1.5" disabled={!canVote || busy !== null} aria-label={poll.question}>
            {poll.options.map((option) => {
              const checked = selected.includes(option.id);
              return (
                <label
                  key={option.id}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm text-foreground/90 transition-colors",
                    checked ? "border-cyan-400/50 bg-cyan-400/10" : "border-foreground/10",
                    canVote ? "cursor-pointer hover:bg-foreground/[0.05]" : "cursor-default",
                  )}>
                  <input
                    type={poll.allowMultiple ? "checkbox" : "radio"}
                    name={`poll-${poll.id}`}
                    checked={checked}
                    onChange={() => toggle(option.id)}
                    className="size-4 shrink-0 accent-cyan-400"
                  />
                  <span className="[overflow-wrap:anywhere]">{option.text}</span>
                </label>
              );
            })}
          </fieldset>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5 text-xs text-foreground/50">
        <span className="mr-auto" data-testid="poll-status">
          {view === "voted" ? "You voted · " : ""}
          {countLabel(poll)} · {status}
        </span>

        {open && canEnd && (
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirmingEnd(true)}>
            {busy === "end" && <Loader2 className="animate-spin" />}
            End poll
          </Button>
        )}

        {view === "results" && open && (
          <>
            <ChartToggle value={chartType} onChange={setChartType} />
            <Button size="sm" variant="ghost" onClick={() => setShowResults(false)}>
              Back to poll
            </Button>
          </>
        )}
        {view === "results" && !open && <ChartToggle value={chartType} onChange={setChartType} />}

        {view === "voted" && (
          <>
            {canVote && (
              <Button size="sm" variant="ghost" onClick={startChanging}>
                Change vote
              </Button>
            )}
            <Button size="sm" onClick={() => setShowResults(true)}>
              View results
            </Button>
          </>
        )}

        {view === "vote" && (
          <>
            {canViewResults && !changing && (
              <Button size="sm" variant="ghost" onClick={() => setShowResults(true)}>
                View results
              </Button>
            )}
            {changing && (
              <>
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void submitVote([])}>
                  Remove vote
                </Button>
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setChanging(false)}>
                  Cancel
                </Button>
              </>
            )}
            {canVote && (
              <Button
                size="sm"
                disabled={selected.length === 0 || busy !== null}
                onClick={() => void submitVote(selected)}>
                {busy === "vote" && <Loader2 className="animate-spin" />}
                {changing ? "Update vote" : "Vote"}
              </Button>
            )}
          </>
        )}
      </div>

      <ConfirmDialog
        open={confirmingEnd}
        onOpenChange={setConfirmingEnd}
        title="End this poll?"
        description="Voting closes now for everyone, and the results are shown as they stand. This can't be undone."
        confirmText="End poll"
        onConfirm={() => void endPoll()}
      />
    </div>
  );
}
