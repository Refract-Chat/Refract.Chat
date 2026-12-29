import { useEffect, useMemo, useState, type DragEvent } from "react";
import { ChevronDown, Search } from "lucide-react";
import {
  isEmojiSectionOpen,
  orderEmojiSections,
  reactionKey,
  searchEmoji,
  standardEmojiFromData,
  type EmojiSearchResult,
  type ICustomEmoji,
  type IEmojiPack,
  type StandardEmoji,
  type StandardEmojiData,
} from "@refract-chat/sdk";

import { useEmojiPacks } from "../hooks/useEmojiPacks";
import { usePreferences } from "../contexts/PreferencesContext";
import { keepsPickerOpen } from "../lib/pickerSelection";
import { getAssetUrl } from "../lib/media";

/** The drag data type an emoji dragged out of the picker carries its reaction key as (quick reaction settings). */
export const EMOJI_DRAG_TYPE = "application/x-refract-reaction";

// the picker's own dataset, reused so searching standard emoji doesn't need a
// second emoji library. loaded once and shared by every panel instance
let standardEmojiPromise: Promise<StandardEmoji[]> | null = null;

function loadStandardEmoji() {
  standardEmojiPromise ??= import("emoji-picker-react/dist/data/emojis.json").then((module) =>
    standardEmojiFromData((module.default ?? module) as StandardEmojiData),
  );

  return standardEmojiPromise;
}

const EMOJI_GRID_CLASS = "grid grid-cols-8 gap-1 p-2";
const EMOJI_BUTTON_CLASS =
  "flex h-8 w-8 cursor-pointer items-center justify-center rounded transition-colors hover:bg-foreground/10";

export type EmojiSelection = { emoji: string } | { customEmojiId: number; name: string };

interface EmojiPickerPanelProps {
  /** `keepOpen` is set when the panel stays open for another pick */
  onSelect: (selection: EmojiSelection, keepOpen: boolean) => void;
  /** false keeps the panel open after every pick; shift-click always does */
  closeOnSelect?: boolean;
  onRequestClose?: () => void;
  /** whether the search box takes focus on opening; a panel set into a page leaves focus where it is */
  autoFocus?: boolean;
  /** emoji can be dragged out, carrying their reaction key as EMOJI_DRAG_TYPE (quick reaction settings) */
  draggable?: boolean;
  searchPlaceholder?: string;
}

type PickEvent = { shiftKey?: boolean } | undefined;

/**
 * One emoji picker for the whole app: the composer and the reaction toolbar
 * both mount this, so there is a single answer to "what can I pick".
 *
 * Standard emoji and the custom packs are sections in the user's chosen order
 * (standard first until they choose). Sections collapse and only what is open
 * renders; the unicode dataset is loaded separately from the panel. Every
 * section uses the same grid and the panel's single scrollbar. Which sections
 * are open is a preference, so it follows the user
 * between pickers, sessions and devices. Searching swaps the sections for one
 * merged result grid, in the same order.
 */
export function EmojiPickerPanel({
  onSelect,
  closeOnSelect = true,
  onRequestClose,
  autoFocus = true,
  draggable = false,
  searchPlaceholder = "search · shift-click for several",
}: EmojiPickerPanelProps) {
  const { enabledEmojiPacks } = useEmojiPacks();
  const { preferences, updatePreferences } = usePreferences();

  const [query, setQuery] = useState("");

  const [standardEmoji, setStandardEmoji] = useState<StandardEmoji[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadStandardEmoji().then((list) => {
      if (!cancelled) setStandardEmoji(list);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const sections = useMemo(
    () => orderEmojiSections(enabledEmojiPacks, preferences.emojiPackOrder),
    [enabledEmojiPacks, preferences.emojiPackOrder],
  );

  const isSectionOpen = (id: string) => isEmojiSectionOpen(id, preferences.emojiPackExpanded);

  const isSearching = query.trim().length > 0;

  const searchResults = useMemo(
    () => searchEmoji(sections, standardEmoji ?? [], query),
    [sections, standardEmoji, query],
  );

  // saved whole, so a section never clicked keeps following the default
  const toggleSection = (id: string) => {
    updatePreferences({ emojiPackExpanded: { ...preferences.emojiPackExpanded, [id]: !isSectionOpen(id) } });
  };

  const choose = (selection: EmojiSelection, event?: PickEvent) => {
    const keepOpen = keepsPickerOpen(closeOnSelect, event);
    onSelect(selection, keepOpen);
    if (!keepOpen) onRequestClose?.();
  };

  return (
    <div className="flex max-h-[min(26rem,var(--radix-popover-content-available-height,26rem))] w-full flex-col">
      <div className="flex items-center gap-2 border-b border-foreground/10 px-3 py-2">
        <Search size={14} className="shrink-0 text-foreground/40" />
        <input
          autoFocus={autoFocus}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={searchPlaceholder}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-foreground/40 focus:outline-none"
        />
      </div>

      <div data-emoji-scroll className="custom-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        {isSearching ? (
          // one result list across standard and custom, in section order
          <SearchResults
            results={searchResults}
            draggable={draggable}
            isLoadingStandard={standardEmoji === null}
            onPickStandard={(emoji, event) => choose({ emoji: emoji.char }, event)}
            onPickCustom={(emoji, event) => choose({ customEmojiId: emoji.id, name: emoji.name }, event)}
          />
        ) : (
          <>
            {sections.map(({ id, pack }) =>
              pack ? (
                <PackSection
                  key={id}
                  pack={pack}
                  draggable={draggable}
                  isOpen={isSectionOpen(id)}
                  onToggle={() => toggleSection(id)}
                  onPick={(emoji, event) => choose({ customEmojiId: emoji.id, name: emoji.name }, event)}
                />
              ) : (
                <div key={id}>
                  <SectionHeader
                    label="Standard emoji"
                    count={null}
                    isOpen={isSectionOpen(id)}
                    onToggle={() => toggleSection(id)}
                  />

                  {isSectionOpen(id) &&
                    (standardEmoji === null ? (
                      <p className="px-2 py-6 text-center text-xs text-foreground/40">loading standard emoji...</p>
                    ) : (
                      <div className={EMOJI_GRID_CLASS}>
                        {standardEmoji.map((emoji) => (
                          <StandardEmojiButton
                            key={emoji.char}
                            emoji={emoji}
                            draggable={draggable}
                            onPick={(selected, event) => choose({ emoji: selected.char }, event)}
                          />
                        ))}
                      </div>
                    ))}
                </div>
              ),
            )}

            {enabledEmojiPacks.length === 0 && (
              <p className="px-3 py-4 text-center text-xs text-foreground/40">
                no emoji packs enabled - turn one on in settings, or ask an admin to import one
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function SectionHeader({
  label,
  count,
  isOpen,
  onToggle,
}: {
  label: string;
  count: number | null;
  isOpen: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="sticky top-0 z-10 flex w-full cursor-pointer items-center gap-2 border-b border-foreground/5 bg-popover/95 px-3 py-2 text-left transition-colors hover:bg-foreground/5">
      <ChevronDown
        size={14}
        className={`shrink-0 text-foreground/40 transition-transform ${isOpen ? "" : "-rotate-90"}`}
      />
      <span className="flex-1 truncate text-xs font-semibold uppercase tracking-wide text-foreground/60">{label}</span>
      {count !== null && <span className="shrink-0 text-[11px] tabular-nums text-foreground/30">{count}</span>}
    </button>
  );
}

function PackSection({
  pack,
  isOpen,
  onToggle,
  onPick,
  draggable,
}: {
  pack: IEmojiPack;
  isOpen: boolean;
  onToggle: () => void;
  onPick: (emoji: ICustomEmoji, event: PickEvent) => void;
  draggable: boolean;
}) {
  return (
    <div>
      <SectionHeader label={pack.name} count={pack.emojis.length} isOpen={isOpen} onToggle={onToggle} />

      {isOpen && (
        <div className={EMOJI_GRID_CLASS}>
          {pack.emojis.map((emoji) => (
            <CustomEmojiButton key={emoji.id} emoji={emoji} onPick={onPick} draggable={draggable} />
          ))}
        </div>
      )}
    </div>
  );
}

function SearchResults({
  results,
  draggable,
  isLoadingStandard,
  onPickStandard,
  onPickCustom,
}: {
  results: EmojiSearchResult[];
  draggable: boolean;
  isLoadingStandard: boolean;
  onPickStandard: (emoji: StandardEmoji, event: PickEvent) => void;
  onPickCustom: (emoji: ICustomEmoji, event: PickEvent) => void;
}) {
  if (results.length === 0) {
    return (
      <p className="px-3 py-4 text-center text-xs text-foreground/40">
        {isLoadingStandard ? "loading emoji..." : "no emoji match that search"}
      </p>
    );
  }

  return (
    <div className={EMOJI_GRID_CLASS}>
      {results.map((result) =>
        result.kind === "standard" ? (
          <StandardEmojiButton
            key={result.emoji.char}
            emoji={result.emoji}
            onPick={onPickStandard}
            draggable={draggable}
          />
        ) : (
          <CustomEmojiButton key={result.emoji.id} emoji={result.emoji} onPick={onPickCustom} draggable={draggable} />
        ),
      )}
    </div>
  );
}

/** what dragging an emoji out of the panel carries: its reaction key, and the emoji as text */
function dragProps(draggable: boolean, key: string, text: string) {
  if (!draggable) return {};
  return {
    draggable: true,
    onDragStart: (event: DragEvent<HTMLButtonElement>) => {
      event.dataTransfer.setData(EMOJI_DRAG_TYPE, key);
      event.dataTransfer.setData("text/plain", text);
      event.dataTransfer.effectAllowed = "copy";
    },
  };
}

function StandardEmojiButton({
  emoji,
  onPick,
  draggable,
}: {
  emoji: StandardEmoji;
  onPick: (emoji: StandardEmoji, event: PickEvent) => void;
  draggable: boolean;
}) {
  return (
    <button
      type="button"
      {...dragProps(draggable, reactionKey({ emoji: emoji.char }), emoji.char)}
      onClick={(event) => onPick(emoji, event)}
      title={emoji.name}
      aria-label={emoji.char}
      className={`${EMOJI_BUTTON_CLASS} text-2xl leading-none`}>
      {emoji.char}
    </button>
  );
}

function CustomEmojiButton({
  emoji,
  onPick,
  draggable,
}: {
  emoji: ICustomEmoji;
  onPick: (emoji: ICustomEmoji, event: PickEvent) => void;
  draggable: boolean;
}) {
  return (
    <button
      type="button"
      {...dragProps(draggable, reactionKey({ customEmojiId: emoji.id }), `:${emoji.name}:`)}
      onClick={(event) => onPick(emoji, event)}
      title={`:${emoji.name}:`}
      className={EMOJI_BUTTON_CLASS}>
      <img
        src={getAssetUrl(emoji.media) || undefined}
        alt={`:${emoji.name}:`}
        loading="lazy"
        className="h-6 w-6 object-contain"
      />
    </button>
  );
}
