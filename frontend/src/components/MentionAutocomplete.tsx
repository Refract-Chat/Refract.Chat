import { ComposerSuggestionList } from "./ComposerSuggestionList";
import { displayInstanceDomain } from "@refract-chat/sdk";
import { FederationPill } from "./FederationPill";
import type { MentionCandidate } from "../lib/mentions";

export function MentionAutocomplete({
  id,
  suggestions,
  activeIndex,
  onPick,
  onHoverIndex,
}: {
  id: string;
  suggestions: MentionCandidate[];
  activeIndex: number;
  onPick: (candidate: MentionCandidate) => void;
  onHoverIndex: (index: number) => void;
}) {
  return (
    <ComposerSuggestionList
      id={id}
      label="Mentions"
      title="Mention a person, role, channel or everyone"
      items={suggestions}
      activeIndex={activeIndex}
      getKey={(item) => item.token}
      getOptionLabel={(item) =>
        `@${item.label} ${item.remote ? `${item.remote.handle}@${displayInstanceDomain(item.remote.instance)} ` : ""}${item.type}`
      }
      onPick={onPick}
      onHoverIndex={onHoverIndex}
      renderItem={(item) => (
        <>
          <span className="min-w-0 truncate">@{item.label}</span>
          {item.remote && item.remote.handle !== item.label && (
            <span className="min-w-0 truncate text-xs text-foreground/50">{item.remote.handle}</span>
          )}
          <FederationPill instance={item.remote?.instance} focusable={false} expanded className="max-w-[40%]" />
          <span className="ml-auto shrink-0 text-xs text-foreground/50">{item.type}</span>
        </>
      )}
    />
  );
}
