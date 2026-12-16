import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Code } from "lucide-react";
import { compileProfileCss, profileCssByteLength, type IProfileCssIssue } from "@refract-chat/sdk";

import { PROFILE_CSS_EXAMPLE, PROFILE_CSS_SELECTORS, PROFILE_CSS_VARIABLES } from "../profile/reference";
import { insertTextareaText } from "../../lib/textareaEditing";
import { cn } from "../ui/utils";

/** the problems that would stop this CSS being saved, as the server will judge it */
export function profileCssIssues(css: string, maxBytes: number): IProfileCssIssue[] {
  if (!css.trim()) return [];
  return compileProfileCss(css, { scope: "editor", maxBytes }).issues;
}

interface ProfileCssEditorProps {
  value: string;
  onChange: (value: string) => void;
  maxBytes: number;
  /** the instance allows custom CSS */
  enabled: boolean;
}

/**
 * Where people write their profile CSS.
 *
 * Checked as it is typed, by the same compiler the server saves through, so
 * a problem shows with its line and column here rather than as a refusal on
 * save.
 */
export function ProfileCssEditor({ value, onChange, maxBytes, enabled }: ProfileCssEditorProps) {
  const [showReference, setShowReference] = useState(false);
  const issues = useMemo(() => profileCssIssues(value, maxBytes), [value, maxBytes]);
  const bytes = useMemo(() => profileCssByteLength(value), [value]);
  const overLimit = bytes > maxBytes;

  if (!enabled) {
    return (
      <div className="rounded-lg border border-foreground/10 bg-foreground/5 p-4 text-sm text-foreground/70">
        Custom profile CSS is turned off on this instance.
        {value.trim() && (
          <button type="button" className="ml-2 text-red-400 hover:underline" onClick={() => onChange("")}>
            Remove yours
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="relative">
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            // indent rather than leave the box
            if (event.key !== "Tab" || event.shiftKey) return;
            event.preventDefault();
            insertTextareaText(event.currentTarget, "  ", onChange);
          }}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder={PROFILE_CSS_EXAMPLE}
          aria-label="Profile CSS"
          aria-invalid={issues.length > 0}
          rows={12}
          className={cn(
            "w-full resize-y rounded-lg border bg-black/30 p-3 font-mono text-xs leading-relaxed text-foreground placeholder:text-foreground/25 focus:outline-none",
            issues.length > 0 ? "border-red-500/50" : "border-foreground/10 focus:border-foreground/30",
          )}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className={cn("tabular-nums", overLimit ? "text-red-400" : "text-foreground/45")}>
          {bytes.toLocaleString()} / {maxBytes.toLocaleString()} bytes
        </span>
        <div className="flex gap-3">
          {!value.trim() && (
            <button
              type="button"
              className="text-foreground/60 hover:text-foreground"
              onClick={() => onChange(PROFILE_CSS_EXAMPLE)}>
              Start from an example
            </button>
          )}
          <button
            type="button"
            className="inline-flex items-center gap-1 text-foreground/60 hover:text-foreground"
            aria-expanded={showReference}
            onClick={() => setShowReference((shown) => !shown)}>
            {showReference ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Code size={12} /> What you can style
          </button>
        </div>
      </div>

      {issues.length > 0 && (
        <ul
          className="space-y-1 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300"
          role="alert">
          {issues.map((issue, index) => (
            <li key={index}>
              <span className="font-mono text-red-200/80">
                {issue.line}:{issue.column}
              </span>{" "}
              {issue.message}
            </li>
          ))}
        </ul>
      )}

      {showReference && (
        <div className="space-y-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3 text-xs text-foreground/70">
          <p>
            Your CSS applies only inside your profile. It can use animations, gradients, filters and your own pictures
            through the variables below, but not load anything from elsewhere or write words: text comes from your name,
            bio and badges. People who turn off profile styles, or ask their system for less motion, see less of it.
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {PROFILE_CSS_SELECTORS.map(([selector, description]) => (
              <div key={selector} className="contents">
                <dt className="font-mono text-foreground/90">{selector}</dt>
                <dd>{description}</dd>
              </div>
            ))}
          </dl>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-foreground/10 pt-3">
            {PROFILE_CSS_VARIABLES.map(([name, description]) => (
              <div key={name} className="contents">
                <dt className="font-mono text-foreground/90">var({name})</dt>
                <dd>{description}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
