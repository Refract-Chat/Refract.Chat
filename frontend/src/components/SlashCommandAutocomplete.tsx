import { ComposerSuggestionList } from "./ComposerSuggestionList";
import type { SlashCommandSpec } from "../lib/slashCommands";

export function SlashCommandAutocomplete({
  id,
  suggestions,
  activeIndex,
  onPick,
  onHoverIndex,
}: {
  id: string;
  suggestions: SlashCommandSpec[];
  activeIndex: number;
  onPick: (command: SlashCommandSpec) => void;
  onHoverIndex: (index: number) => void;
}) {
  return (
    <ComposerSuggestionList
      id={id}
      label="Commands"
      title="Commands"
      items={suggestions}
      activeIndex={activeIndex}
      getKey={(item) => item.name}
      getOptionLabel={(item) => `/${item.token} ${item.description}`}
      onPick={onPick}
      onHoverIndex={onHoverIndex}
      renderItem={(item) => (
        <>
          <span className="shrink-0 font-mono font-semibold">/{item.token}</span>
          {item.args && <span className="shrink-0 font-mono text-xs text-foreground/40">{item.args}</span>}
          <span className="ml-auto truncate text-xs text-foreground/50">{item.description}</span>
        </>
      )}
    />
  );
}

/**
 * What the command being written does and still needs, shown above the
 * composer once its name is settled and the suggestion list has closed.
 */
export function SlashCommandHint({ id, command, args }: { id: string; command: SlashCommandSpec; args: string }) {
  const needsArgs = !!command.requiresArgs && args.length === 0;

  return (
    <div
      id={id}
      className="pointer-events-none absolute bottom-full left-0 right-0 z-20 mb-2 flex items-center gap-2 overflow-hidden rounded-xl border border-foreground/15 bg-popover/95 px-3 py-1.5 text-xs shadow-lg glass-menu">
      <span className="shrink-0 font-mono font-semibold text-foreground">/{command.token}</span>
      {command.args && (
        <span className={`shrink-0 font-mono ${needsArgs ? "text-primary" : "text-foreground/40"}`}>
          {command.args}
        </span>
      )}
      <span className="min-w-0 truncate text-foreground/60">{command.description}</span>
      {!command.requiresArgs && <span className="ml-auto shrink-0 text-foreground/40">enter to send</span>}
    </div>
  );
}
