import { DragDropContext, Draggable, Droppable, type DropResult } from "@hello-pangea/dnd";
import { GripVertical } from "lucide-react";
import { orderEmojiSections } from "@refract-chat/sdk";

import { useEmojiPacks } from "../hooks/useEmojiPacks";
import { usePreferences } from "../contexts/PreferencesContext";
import { Switch } from "./ui/switch";
import { cn } from "./ui/utils";
import { getAssetUrl } from "../lib/media";
import { InfoHint } from "./ui/info-hint";

// the standard set has no images of its own to preview, so a few faces stand in
const STANDARD_PREVIEW = ["😀", "😂", "😍", "👍", "🎉", "🔥"];

/**
 * Per-user emoji settings: emoticon conversion, and the packs in the picker.
 *
 * Packs, standard emoji included, are dragged into the order the picker shows
 * them. Switching a pack off only hides it from the picker. Emoji from a
 * disabled pack still render in messages other people sent, because hiding a
 * pack is a preference about what you insert, not a filter on what you can read.
 */
export function EmojiPackSettings() {
  const { emojiPacks, setEmojiPackEnabled } = useEmojiPacks();
  const { preferences, updatePreferences } = usePreferences();

  const disabled = new Set(preferences.disabledEmojiPacks ?? []);
  const sections = orderEmojiSections(emojiPacks, preferences.emojiPackOrder);
  const convertEmoticons = preferences.convertEmoticons ?? true;

  // the whole order is saved, standard included, so a pack added later lands
  // after everything placed by hand rather than among it
  const handleDragEnd = ({ source, destination }: DropResult) => {
    if (!destination || destination.index === source.index) return;

    const ids = sections.map((section) => section.id);
    const [moved] = ids.splice(source.index, 1);
    ids.splice(destination.index, 0, moved);
    updatePreferences({ emojiPackOrder: ids });
  };

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="space-y-4">
        <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Emoticons</h3>
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Convert emoticons to emoji</h4>
              <InfoHint>
                Turn :) :D :P :S (Y) and friends into 🙂 😃 😛 😟 👍🏻 after a space. Press Backspace once to restore the
                shortcut, or put a backslash in front, as in \:), to keep one as text.
              </InfoHint>
            </div>
          </div>
          <Switch
            checked={convertEmoticons}
            onCheckedChange={(checked) => updatePreferences({ convertEmoticons: checked })}
            aria-label="Convert emoticons to emoji"
          />
        </div>
      </div>

      <div className="space-y-4">
        <div className="flex items-center mb-4">
          <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider">Packs</h3>
          <InfoHint>
            Drag packs into the order you want them in your emoji picker, and choose which appear there at all. Turning
            a pack off does not hide emoji in messages other people have already sent.
          </InfoHint>
        </div>

        {emojiPacks.length === 0 ? (
          <p className="text-sm text-foreground/50">
            No emoji packs have been added to this instance yet. An admin can import one from Instance Management.
          </p>
        ) : (
          <>
            <DragDropContext onDragEnd={handleDragEnd}>
              <Droppable droppableId="emoji-pack-order">
                {(provided) => (
                  <div className="space-y-2" ref={provided.innerRef} {...provided.droppableProps}>
                    {sections.map(({ id, pack }, index) => {
                      const name = pack ? pack.name : "Standard emoji";
                      const isEnabled = !pack || !disabled.has(pack.slug);
                      const preview = pack ? pack.emojis.slice(0, 6) : [];

                      return (
                        <Draggable key={id} draggableId={id} index={index}>
                          {(drag, snapshot) => (
                            <div
                              ref={drag.innerRef}
                              {...drag.draggableProps}
                              style={{ ...drag.draggableProps.style, userSelect: "none" }}
                              className={cn(
                                "flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 px-4 py-3",
                                snapshot.isDragging && "border-foreground/25 shadow-lg",
                              )}>
                              <div
                                {...drag.dragHandleProps}
                                aria-label={`Reorder ${name}`}
                                className="cursor-grab text-foreground/40 hover:text-foreground/70 active:cursor-grabbing">
                                <GripVertical size={16} />
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="truncate text-sm font-medium text-foreground">{name}</span>
                                  {pack && (
                                    <span className="shrink-0 text-xs text-foreground/40">{pack.emojis.length}</span>
                                  )}
                                </div>

                                <div
                                  className={cn(
                                    "mt-1.5 flex items-center gap-1",
                                    !isEnabled && "opacity-40 grayscale",
                                  )}>
                                  {pack
                                    ? preview.map((emoji) => (
                                        <img
                                          key={emoji.id}
                                          src={getAssetUrl(emoji.media) || undefined}
                                          alt={`:${emoji.name}:`}
                                          title={`:${emoji.name}:`}
                                          loading="lazy"
                                          className="h-5 w-5 object-contain"
                                        />
                                      ))
                                    : STANDARD_PREVIEW.map((emoji) => (
                                        <span key={emoji} className="w-5 text-center text-base leading-5">
                                          {emoji}
                                        </span>
                                      ))}
                                  {pack && pack.emojis.length > preview.length && (
                                    <span className="ml-1 text-[11px] text-foreground/30">
                                      +{pack.emojis.length - preview.length}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {pack ? (
                                <Switch
                                  checked={isEnabled}
                                  onCheckedChange={(next) => setEmojiPackEnabled(pack.slug, next)}
                                  aria-label={`toggle ${pack.name} emoji pack`}
                                />
                              ) : (
                                <span className="shrink-0 text-xs text-foreground/40">always on</span>
                              )}
                            </div>
                          )}
                        </Draggable>
                      );
                    })}
                    {provided.placeholder}
                  </div>
                )}
              </Droppable>
            </DragDropContext>
          </>
        )}
      </div>
    </div>
  );
}
