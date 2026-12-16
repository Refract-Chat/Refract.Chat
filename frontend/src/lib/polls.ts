// what a poll offers when it is made, and how its results are worked out and drawn

import { MAX_POLL_DURATION_SECONDS, MIN_POLL_DURATION_SECONDS, type IMessagePoll } from "@refract-chat/sdk";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const POLL_DURATION_PRESETS: readonly { label: string; seconds: number }[] = [
  { label: "1 hour", seconds: HOUR },
  { label: "4 hours", seconds: 4 * HOUR },
  { label: "8 hours", seconds: 8 * HOUR },
  { label: "1 day", seconds: DAY },
  { label: "3 days", seconds: 3 * DAY },
  { label: "1 week", seconds: 7 * DAY },
  { label: "2 weeks", seconds: 14 * DAY },
];

/** one colour per answer, in answer order; polls stop at as many answers as there are colours */
export function pollSeriesColor(index: number): string {
  return `var(--poll-series-${index + 1})`;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** a time as a datetime-local input shows it, in the viewer's own timezone */
export function toDateTimeLocalValue(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * How long from now until a chosen end time, or null when it is outside what a
 * poll may run for. Rounded down to the second, so the server never sees a
 * poll ending later than the time picked.
 */
export function secondsUntil(dateTimeLocal: string, now: number = Date.now()): number | null {
  const endsAt = new Date(dateTimeLocal).getTime();
  if (!Number.isFinite(endsAt)) return null;

  const seconds = Math.floor((endsAt - now) / 1000);
  return seconds >= MIN_POLL_DURATION_SECONDS && seconds <= MAX_POLL_DURATION_SECONDS ? seconds : null;
}

/**
 * "3h left", to the nearest whole unit, in the largest unit under which it is
 * at least 1. Rounded rather than cut down, so an hour's poll starts at "1h"
 * rather than "59m", and one that has just rounded up moves to the next unit.
 */
export function describeTimeLeft(endsAt: string, now: number = Date.now()): string {
  const remaining = (Date.parse(endsAt) - now) / 1000;
  if (!(remaining > 0)) return "Ended";
  if (remaining < MINUTE) return "Less than a minute left";

  const minutes = Math.round(remaining / MINUTE);
  if (minutes < 60) return `${minutes}m left`;
  const hours = Math.round(remaining / HOUR);
  if (hours < 24) return `${hours}h left`;
  return `${Math.round(remaining / DAY)}d left`;
}

export type PollResult = {
  id: number;
  text: string;
  votes: number;
  me: boolean;
  // of all votes cast, 0 to 1
  share: number;
  // whole percentages that add up to 100 across the poll
  percent: number;
  // most votes, once anyone has voted; a tie has several
  leading: boolean;
};

/**
 * Each answer's share of the votes cast.
 *
 * Shares are of votes rather than voters, so a pie adds up even when people
 * could pick several answers. Percentages are rounded by largest remainder:
 * rounding each on its own can leave a poll adding up to 99% or 101%.
 */
export function pollResults(poll: Pick<IMessagePoll, "options">): { results: PollResult[]; totalVotes: number } {
  const totalVotes = poll.options.reduce((sum, option) => sum + option.votes, 0);
  const most = Math.max(0, ...poll.options.map((option) => option.votes));

  const exact = poll.options.map((option) => (totalVotes > 0 ? (option.votes / totalVotes) * 100 : 0));
  const percents = exact.map(Math.floor);
  const shortfall = totalVotes > 0 ? 100 - percents.reduce((sum, value) => sum + value, 0) : 0;
  exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
    .slice(0, shortfall)
    .forEach(({ index }) => (percents[index] += 1));

  return {
    totalVotes,
    results: poll.options.map((option, index) => ({
      id: option.id,
      text: option.text,
      votes: option.votes,
      me: option.me,
      share: totalVotes > 0 ? option.votes / totalVotes : 0,
      percent: percents[index],
      leading: most > 0 && option.votes === most,
    })),
  };
}

export type PieSlice = { id: number; index: number; path: string; startAngle: number; endAngle: number };

/**
 * Wedges for the answers with votes, clockwise from twelve o'clock, in a
 * `size`-wide square. Angles are in radians from twelve o'clock; the borders
 * between wedges are where the chart cuts its gaps. One answer with every vote
 * is a whole circle, which an arc cannot draw, so it gets two half arcs.
 */
export function pieSlices(results: Pick<PollResult, "id" | "share">[], size: number): PieSlice[] {
  const radius = size / 2;
  const point = (angle: number) =>
    `${(radius + radius * Math.sin(angle)).toFixed(3)} ${(radius - radius * Math.cos(angle)).toFixed(3)}`;

  const slices: PieSlice[] = [];
  let angle = 0;
  results.forEach((result, index) => {
    if (result.share <= 0) return;
    const startAngle = angle;
    const endAngle = angle + result.share * Math.PI * 2;
    angle = endAngle;

    const path =
      result.share >= 1
        ? `M ${point(0)} A ${radius} ${radius} 0 1 1 ${point(Math.PI)} A ${radius} ${radius} 0 1 1 ${point(0)} Z`
        : `M ${radius} ${radius} L ${point(startAngle)} A ${radius} ${radius} 0 ${endAngle - startAngle > Math.PI ? 1 : 0} 1 ${point(endAngle)} Z`;
    slices.push({ id: result.id, index, path, startAngle, endAngle });
  });
  return slices;
}
