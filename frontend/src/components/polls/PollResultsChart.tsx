import { useId, useState } from "react";
import { Check, Trophy } from "lucide-react";
import type { IMessagePoll, PollChartType } from "@refract-chat/sdk";

import { cn } from "../ui/utils";
import { pieSlices, pollResults, pollSeriesColor, type PollResult } from "../../lib/polls";

const PIE_SIZE = 128;

const voteCount = (votes: number) => `${votes} ${votes === 1 ? "vote" : "votes"}`;

/** the viewer's own pick, and the winner once voting has closed: said in words, not just marked */
function AnswerMarks({ result, ended }: { result: PollResult; ended: boolean }) {
  return (
    <>
      {result.me && (
        <span className="inline-flex shrink-0 items-center text-foreground/60" title="Your vote">
          <Check size={13} aria-hidden />
          <span className="sr-only">(your vote)</span>
        </span>
      )}
      {ended && result.leading && (
        <span className="inline-flex shrink-0 items-center text-foreground/60" title="Most votes">
          <Trophy size={13} aria-hidden />
          <span className="sr-only">(most votes)</span>
        </span>
      )}
    </>
  );
}

function Tally({ result }: { result: PollResult }) {
  return (
    <span className="shrink-0 text-xs tabular-nums text-foreground/60">
      {voteCount(result.votes)} · {result.percent}%
    </span>
  );
}

/**
 * One bar per answer, all one colour: the labels say which answer is which, so
 * colour is only used once voting has closed, to pick out the winner.
 */
function BarResults({ results, ended }: { results: PollResult[]; ended: boolean }) {
  return (
    <ul className="space-y-2.5" data-testid="poll-bar-chart">
      {results.map((result) => (
        <li key={result.id}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-1.5 text-foreground/90">
              <span className="[overflow-wrap:anywhere]">{result.text}</span>
              <AnswerMarks result={result} ended={ended} />
            </span>
            <Tally result={result} />
          </div>
          <div className="mt-1 h-2.5 rounded-r-[4px] bg-foreground/[0.07]">
            <div
              className={cn(
                "h-full rounded-r-[4px] transition-[width] duration-300",
                ended && !result.leading && "bg-foreground/25",
              )}
              style={{
                width: `${result.share * 100}%`,
                background: !ended || result.leading ? pollSeriesColor(0) : undefined,
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The share of the votes as a pie, with a legend that is also the table of
 * results. The gaps between wedges are cut out of the pie with a mask rather
 * than drawn in a background colour, since the card behind it is translucent.
 */
function PieResults({ results, ended, totalVotes }: { results: PollResult[]; ended: boolean; totalVotes: number }) {
  const maskId = `poll-pie-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [active, setActive] = useState<number | null>(null);
  const slices = pieSlices(results, PIE_SIZE);
  const radius = PIE_SIZE / 2;

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3" data-testid="poll-pie-chart">
      <svg
        width={PIE_SIZE}
        height={PIE_SIZE}
        viewBox={`0 0 ${PIE_SIZE} ${PIE_SIZE}`}
        role="img"
        aria-label={results.map((result) => `${result.text}: ${result.percent}%`).join(", ")}
        className="shrink-0">
        {totalVotes === 0 ? (
          <circle cx={radius} cy={radius} r={radius - 0.5} fill="none" stroke="currentColor" strokeOpacity={0.15} />
        ) : (
          <>
            <defs>
              <mask id={maskId}>
                <rect width={PIE_SIZE} height={PIE_SIZE} fill="white" />
                {slices.length > 1 &&
                  slices.map((slice) => (
                    <line
                      key={slice.id}
                      x1={radius}
                      y1={radius}
                      x2={radius + (radius + 2) * Math.sin(slice.startAngle)}
                      y2={radius - (radius + 2) * Math.cos(slice.startAngle)}
                      stroke="black"
                      strokeWidth={2}
                    />
                  ))}
              </mask>
            </defs>
            <g mask={`url(#${maskId})`}>
              {slices.map((slice) => {
                const result = results[slice.index];
                return (
                  <path
                    key={slice.id}
                    d={slice.path}
                    fill={pollSeriesColor(slice.index)}
                    opacity={active === null || active === slice.id ? 1 : 0.35}
                    className="transition-opacity"
                    onMouseEnter={() => setActive(slice.id)}
                    onMouseLeave={() => setActive(null)}>
                    <title>{`${result.text}: ${voteCount(result.votes)} (${result.percent}%)`}</title>
                  </path>
                );
              })}
            </g>
          </>
        )}
      </svg>

      <ul className="min-w-0 flex-1 basis-40 space-y-1">
        {results.map((result, index) => (
          <li
            key={result.id}
            onMouseEnter={() => setActive(result.id)}
            onMouseLeave={() => setActive(null)}
            className={cn(
              "flex items-center gap-2 rounded-md px-1.5 py-0.5 text-sm transition-colors",
              active === result.id && "bg-foreground/[0.06]",
            )}>
            <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: pollSeriesColor(index) }} />
            <span className="flex min-w-0 flex-1 items-center gap-1.5 text-foreground/90">
              <span className="[overflow-wrap:anywhere]">{result.text}</span>
              <AnswerMarks result={result} ended={ended} />
            </span>
            <Tally result={result} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PollResultsChart({
  poll,
  chartType,
  ended,
}: {
  poll: IMessagePoll;
  chartType: PollChartType;
  ended: boolean;
}) {
  const { results, totalVotes } = pollResults(poll);

  return (
    <div className="space-y-2">
      {chartType === "pie" ? (
        <PieResults results={results} ended={ended} totalVotes={totalVotes} />
      ) : (
        <BarResults results={results} ended={ended} />
      )}
      {poll.allowMultiple && totalVotes > poll.totalVoters && (
        <p className="text-[11px] text-foreground/50">
          People could pick more than one answer: {poll.totalVoters} cast {totalVotes} votes, and each share is of the
          votes.
        </p>
      )}
    </div>
  );
}
