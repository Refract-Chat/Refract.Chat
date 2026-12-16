import { ComposerSuggestionList } from "./ComposerSuggestionList";
import { EmojiSuggestion } from "../lib/emojiAutocomplete";
import { getAssetUrl } from "../lib/media";

interface EmojiAutocompleteProps {
  id: string;
  suggestions: EmojiSuggestion[];
  activeIndex: number;
  term: string;
  onPick: (suggestion: EmojiSuggestion) => void;
  onHoverIndex: (index: number) => void;
}

/** Suggestion list for a partially typed `:name`. */
export function EmojiAutocomplete({
  id,
  suggestions,
  activeIndex,
  term,
  onPick,
  onHoverIndex,
}: EmojiAutocompleteProps) {
  return (
    <ComposerSuggestionList
      id={id}
      label="Emoji"
      title={
        <>
          emoji matching <span className="normal-case text-foreground/80">:{term}</span>
        </>
      }
      items={suggestions}
      activeIndex={activeIndex}
      getKey={(suggestion) => suggestion.emoji.id}
      getOptionLabel={(suggestion) => `:${suggestion.emoji.name}:`}
      onPick={onPick}
      onHoverIndex={onHoverIndex}
      renderItem={(suggestion) => (
        <>
          <img
            src={getAssetUrl(suggestion.emoji.media) || undefined}
            alt=""
            loading="lazy"
            className="h-6 w-6 shrink-0 object-contain"
          />
          <span className="min-w-0 flex-1 truncate text-foreground/90">:{suggestion.emoji.name}:</span>
          <span className="shrink-0 text-[11px] text-foreground/30">{suggestion.packName}</span>
        </>
      )}
    />
  );
}
