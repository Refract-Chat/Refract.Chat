import type { IMessagePoll, IPollInput } from "./types/api.base.js";
import {
  DEFAULT_POLL_DURATION_SECONDS,
  MAX_POLL_DURATION_SECONDS,
  MAX_POLL_OPTION_LENGTH,
  MAX_POLL_OPTIONS,
  MAX_POLL_QUESTION_LENGTH,
  MIN_POLL_DURATION_SECONDS,
  MIN_POLL_OPTIONS,
  POLL_CHART_TYPES,
  type PollChartType,
} from "./types/const.js";

export type PollInputResult = { ok: true; poll: IPollInput } | { ok: false; message: string };

// a poll's question and answers are one line each wherever they are shown
const tidy = (value: string) => value.replace(/\s+/g, " ").trim();

/**
 * Tidy what someone typed into a poll, or say what is wrong with it.
 *
 * Shared so the composer holds its button back for exactly what the server
 * would refuse. Blank answers are dropped rather than refused: an empty row
 * left at the bottom of the form is not a mistake worth stopping for. Missing
 * settings take their defaults; present but malformed ones are refused.
 */
export function normalizePollInput(input: unknown): PollInputResult {
  const body = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;

  if (typeof body.question !== "string") return { ok: false, message: "Ask a question." };
  const question = tidy(body.question);
  if (!question) return { ok: false, message: "Ask a question." };
  if (question.length > MAX_POLL_QUESTION_LENGTH) {
    return { ok: false, message: `Keep the question to ${MAX_POLL_QUESTION_LENGTH} characters.` };
  }

  if (!Array.isArray(body.options) || body.options.some((option) => typeof option !== "string")) {
    return { ok: false, message: "Answers must be text." };
  }
  const options = (body.options as string[]).map(tidy).filter((option) => option.length > 0);
  if (options.length < MIN_POLL_OPTIONS) {
    return { ok: false, message: `Add at least ${MIN_POLL_OPTIONS} answers.` };
  }
  if (options.length > MAX_POLL_OPTIONS) {
    return { ok: false, message: `A poll can have at most ${MAX_POLL_OPTIONS} answers.` };
  }
  if (options.some((option) => option.length > MAX_POLL_OPTION_LENGTH)) {
    return { ok: false, message: `Keep each answer to ${MAX_POLL_OPTION_LENGTH} characters.` };
  }
  // two identical answers would split one choice's votes between them
  if (new Set(options.map((option) => option.toLocaleLowerCase())).size !== options.length) {
    return { ok: false, message: "Each answer must be different." };
  }

  if (body.allowMultiple !== undefined && typeof body.allowMultiple !== "boolean") {
    return { ok: false, message: "allowMultiple must be true or false." };
  }

  const chartType = body.chartType ?? "bar";
  if (!POLL_CHART_TYPES.includes(chartType as PollChartType)) {
    return { ok: false, message: `Results are drawn as ${POLL_CHART_TYPES.join(" or ")}.` };
  }

  const durationSeconds = body.durationSeconds ?? DEFAULT_POLL_DURATION_SECONDS;
  if (
    !Number.isInteger(durationSeconds) ||
    (durationSeconds as number) < MIN_POLL_DURATION_SECONDS ||
    (durationSeconds as number) > MAX_POLL_DURATION_SECONDS
  ) {
    return { ok: false, message: "A poll can run for between a minute and 30 days." };
  }

  return {
    ok: true,
    poll: {
      question,
      options,
      allowMultiple: body.allowMultiple === true,
      chartType: chartType as PollChartType,
      durationSeconds: durationSeconds as number,
    },
  };
}

/** whether votes can still be cast or changed */
export function isPollOpen(poll: Pick<IMessagePoll, "endsAt">, now: number = Date.now()): boolean {
  const endsAt = Date.parse(poll.endsAt);
  return Number.isFinite(endsAt) && now < endsAt;
}
