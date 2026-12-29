import { useEffect, useRef, useState } from "react";
import { ChartBar, ChartPie, CircleDot, ListChecks, Plus, X } from "lucide-react";
import {
  DEFAULT_POLL_DURATION_SECONDS,
  MAX_POLL_DURATION_SECONDS,
  MAX_POLL_OPTION_LENGTH,
  MAX_POLL_OPTIONS,
  MAX_POLL_QUESTION_LENGTH,
  MIN_POLL_DURATION_SECONDS,
  MIN_POLL_OPTIONS,
  normalizePollInput,
  type IPollInput,
  type PollChartType,
} from "@refract-chat/sdk";

import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalFooter,
  GlassModalHeader,
  GlassModalTitle,
} from "../ui/glass-modal";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { cn } from "../ui/utils";
import { POLL_DURATION_PRESETS, secondsUntil, toDateTimeLocalValue } from "../../lib/polls";
import { dateInputLang } from "../../lib/systemDateFormat";

const CUSTOM_DURATION = "custom";
const fieldLabel = "text-xs font-bold text-foreground/70 uppercase tracking-wide";

/** two side-by-side choices, like a pair of radio buttons that look like a switch */
function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; Icon: typeof ChartBar }[];
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="grid grid-cols-2 gap-1 rounded-lg border border-foreground/10 p-1">
      {options.map(({ value: option, label: optionLabel, Icon }) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={value === option}
          onClick={() => onChange(option)}
          className={cn(
            "flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-foreground/60 transition-colors hover:text-foreground",
            value === option && "bg-foreground/10 text-foreground",
          )}>
          <Icon size={15} aria-hidden />
          {optionLabel}
        </button>
      ))}
    </div>
  );
}

/**
 * Where a poll is put together before it is posted: the question, its
 * answers, whether people pick one or several, how long it runs, and how its
 * results are drawn. A refusal keeps the dialog open with everything typed.
 */
export function CreatePollDialog({
  open,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // true once the poll is posted; false leaves the dialog open, the reason already shown
  onSubmit: (poll: IPollInput) => Promise<boolean>;
}) {
  const [question, setQuestion] = useState("");
  const [answers, setAnswers] = useState<string[]>(["", ""]);
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [chartType, setChartType] = useState<PollChartType>("bar");
  const [duration, setDuration] = useState(String(DEFAULT_POLL_DURATION_SECONDS));
  const [customEnd, setCustomEnd] = useState("");
  const [posting, setPosting] = useState(false);
  const answerRefs = useRef<(HTMLInputElement | null)[]>([]);
  const focusAnswerRef = useRef<number | null>(null);

  // every opening starts a fresh poll
  useEffect(() => {
    if (!open) return;
    setQuestion("");
    setAnswers(["", ""]);
    setAllowMultiple(false);
    setChartType("bar");
    setDuration(String(DEFAULT_POLL_DURATION_SECONDS));
    setCustomEnd(toDateTimeLocalValue(Date.now() + DEFAULT_POLL_DURATION_SECONDS * 1000));
  }, [open]);

  // after adding a row from the keyboard, carry on typing in it
  useEffect(() => {
    if (focusAnswerRef.current === null) return;
    answerRefs.current[focusAnswerRef.current]?.focus();
    focusAnswerRef.current = null;
  }, [answers.length]);

  const durationSeconds = duration === CUSTOM_DURATION ? secondsUntil(customEnd) : Number(duration);
  const checked = normalizePollInput({ question, options: answers, allowMultiple, chartType, durationSeconds });
  const problem =
    duration === CUSTOM_DURATION && durationSeconds === null
      ? "Pick an end time between a minute and 30 days from now."
      : checked.ok
        ? null
        : checked.message;
  // say what's missing only once there is something to fix, not on an empty form
  const showProblem = problem !== null && (question.trim().length > 0 || answers.some((answer) => answer.trim()));

  const setAnswer = (index: number, value: string) =>
    setAnswers((current) => current.map((answer, at) => (at === index ? value : answer)));

  const addAnswer = (focus = false) => {
    if (answers.length >= MAX_POLL_OPTIONS) return;
    if (focus) focusAnswerRef.current = answers.length;
    setAnswers((current) => [...current, ""]);
  };

  const removeAnswer = (index: number) => setAnswers((current) => current.filter((_, at) => at !== index));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!checked.ok || problem !== null || posting) return;
    setPosting(true);
    try {
      if (await onSubmit(checked.poll)) onOpenChange(false);
    } finally {
      setPosting(false);
    }
  };

  const now = Date.now();

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent className="sm:max-w-[460px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">Create a poll</GlassModalTitle>
          <GlassModalDescription>
            Votes are anonymous: people see how many chose each answer, not who.
          </GlassModalDescription>
        </GlassModalHeader>

        <form onSubmit={(event) => void submit(event)} className="mt-2 space-y-4">
          <div className="space-y-2">
            <label htmlFor="poll-question" className={fieldLabel}>
              Question
            </label>
            <Input
              id="poll-question"
              value={question}
              maxLength={MAX_POLL_QUESTION_LENGTH}
              placeholder="What should we ask?"
              onChange={(event) => setQuestion(event.target.value)}
              autoFocus
            />
          </div>

          <fieldset className="space-y-2">
            <legend className={cn(fieldLabel, "mb-2")}>Answers</legend>
            {answers.map((answer, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  ref={(node) => {
                    answerRefs.current[index] = node;
                  }}
                  aria-label={`Answer ${index + 1}`}
                  value={answer}
                  maxLength={MAX_POLL_OPTION_LENGTH}
                  placeholder={`Answer ${index + 1}`}
                  onChange={(event) => setAnswer(index, event.target.value)}
                  onKeyDown={(event) => {
                    // enter moves down the list, adding a row at the end, instead of posting half a poll
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    if (index < answers.length - 1) answerRefs.current[index + 1]?.focus();
                    else addAnswer(true);
                  }}
                />
                {answers.length > MIN_POLL_OPTIONS && (
                  <button
                    type="button"
                    onClick={() => removeAnswer(index)}
                    className="shrink-0 rounded-md p-1.5 text-foreground/40 transition-colors hover:bg-foreground/10 hover:text-foreground"
                    aria-label={`Remove answer ${index + 1}`}
                    title="Remove answer">
                    <X size={15} />
                  </button>
                )}
              </div>
            ))}
            {answers.length < MAX_POLL_OPTIONS && (
              <button
                type="button"
                onClick={() => addAnswer(true)}
                className="flex items-center gap-1.5 rounded-md px-1 py-1 text-sm text-foreground/60 transition-colors hover:text-foreground">
                <Plus size={15} aria-hidden />
                Add an answer
              </button>
            )}
          </fieldset>

          <div className="space-y-2">
            <span className={fieldLabel}>People can</span>
            <Segmented
              label="People can"
              value={allowMultiple ? "multiple" : "single"}
              onChange={(value) => setAllowMultiple(value === "multiple")}
              options={[
                { value: "single", label: "Pick one", Icon: CircleDot },
                { value: "multiple", label: "Pick several", Icon: ListChecks },
              ]}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <span className={fieldLabel}>Voting closes</span>
              <Select value={duration} onValueChange={setDuration}>
                <SelectTrigger aria-label="Voting closes">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {POLL_DURATION_PRESETS.map((preset) => (
                    <SelectItem key={preset.seconds} value={String(preset.seconds)}>
                      In {preset.label}
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM_DURATION}>At a time I pick…</SelectItem>
                </SelectContent>
              </Select>
              {duration === CUSTOM_DURATION && (
                <Input
                  type="datetime-local"
                  lang={dateInputLang}
                  aria-label="Closing time"
                  value={customEnd}
                  min={toDateTimeLocalValue(now + MIN_POLL_DURATION_SECONDS * 1000)}
                  max={toDateTimeLocalValue(now + MAX_POLL_DURATION_SECONDS * 1000)}
                  onChange={(event) => setCustomEnd(event.target.value)}
                />
              )}
            </div>

            <div className="space-y-2">
              <span className={fieldLabel}>Show results as</span>
              <Segmented
                label="Show results as"
                value={chartType}
                onChange={setChartType}
                options={[
                  { value: "bar", label: "Bars", Icon: ChartBar },
                  { value: "pie", label: "Pie", Icon: ChartPie },
                ]}
              />
            </div>
          </div>

          <GlassModalFooter className="items-center gap-2">
            {showProblem && (
              <p className="mr-auto text-xs text-rose-300" role="status">
                {problem}
              </p>
            )}
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="px-4 py-2 text-sm font-medium text-foreground hover:underline">
              Cancel
            </button>
            <button
              type="submit"
              disabled={problem !== null || posting}
              className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed px-6 py-2 rounded-md text-sm font-medium transition-opacity">
              {posting ? "Posting..." : "Post poll"}
            </button>
          </GlassModalFooter>
        </form>
      </GlassModalContent>
    </GlassModal>
  );
}
