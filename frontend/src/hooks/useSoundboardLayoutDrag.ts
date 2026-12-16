import { useState, type DragEvent, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { api, toApiErrorResponse, type ISoundboardCategory, type ISoundboardSound } from "@refract-chat/sdk";

import { moveBeside, moveBy } from "../lib/shell";
import { soundboardStore } from "../lib/stores/soundboardStore";

const SOUND_DRAG_TYPE = "application/x-refract-sound";
const SOUND_CATEGORY_DRAG_TYPE = "application/x-refract-sound-category";

/** Uncategorized's place in the order; category ids are positive */
export const UNCATEGORIZED_KEY = 0;

type LayoutDrag =
  | { kind: "sound"; id: number; over: number | null }
  | { kind: "category"; key: number; over: { key: number; after: boolean } | null };

const lowerHalf = (event: DragEvent<HTMLElement>) => {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY > bounds.top + bounds.height / 2;
};

const arrowStep = (event: KeyboardEvent<HTMLElement>): -1 | 1 | null =>
  event.altKey && event.key === "ArrowUp" ? -1 : event.altKey && event.key === "ArrowDown" ? 1 : null;

const failed = (error: unknown, fallback: string) => toast.error(toApiErrorResponse(error).message || fallback);

/**
 * Dragging in Server Settings -> Soundboard, like channels in the sidebar: a
 * sound drops into another category (anywhere on its section), and a
 * category, Uncategorized included, drops before or after another one. Alt
 * and the arrow keys do the same from the keyboard. Each move shows at once
 * and is put back if the server refuses it.
 *
 * `order` is every group's key in display order, Uncategorized as
 * UNCATEGORIZED_KEY.
 */
export function useSoundboardLayoutDrag({
  enabled,
  serverId,
  order,
  sounds,
  categories,
}: {
  enabled: boolean;
  serverId: number;
  order: number[];
  sounds: ISoundboardSound[];
  categories: ISoundboardCategory[];
}) {
  const [drag, setDrag] = useState<LayoutDrag | null>(null);
  const end = () => setDrag(null);

  const moveSound = (soundId: number, key: number) => {
    const categoryId = key === UNCATEGORIZED_KEY ? null : key;
    const sound = sounds.find((each) => each.id === soundId);
    if (!sound || (sound.categoryId ?? null) === categoryId) return;
    soundboardStore.arrange(serverId, {
      sounds: sounds.map((each) => (each.id === soundId ? { ...each, categoryId } : each)),
    });
    api.soundboard.update(serverId, soundId, { categoryId }).catch((error) => {
      failed(error, "That sound could not be moved.");
      void soundboardStore.reload(serverId);
    });
  };

  const placeCategories = (next: number[]) => {
    if (next.every((key, index) => order[index] === key)) return;
    const byId = new Map(categories.map((category) => [category.id, category]));
    soundboardStore.arrange(serverId, {
      categories: next.flatMap((key) => byId.get(key) ?? []),
      uncategorizedPosition: next.indexOf(UNCATEGORIZED_KEY),
    });
    api.soundboard
      .reorderCategories(
        serverId,
        next.map((key) => (key === UNCATEGORIZED_KEY ? null : key)),
      )
      .catch((error) => {
        failed(error, "The categories could not be reordered.");
        void soundboardStore.reload(serverId);
      });
  };

  const draggingSound = (event: DragEvent<HTMLElement>) =>
    enabled && drag?.kind === "sound" && event.dataTransfer.types.includes(SOUND_DRAG_TYPE);
  const draggingCategory = (event: DragEvent<HTMLElement>) =>
    enabled && drag?.kind === "category" && event.dataTransfer.types.includes(SOUND_CATEGORY_DRAG_TYPE);

  /** after a move from the keyboard, focus what moved once it is drawn in its new place */
  const focusMoved = (event: KeyboardEvent<HTMLElement>, selector: string) => {
    const root = event.currentTarget.closest("[data-soundboard-layout]") ?? document;
    requestAnimationFrame(() => root.querySelector<HTMLElement>(selector)?.focus());
  };

  return {
    /** a sound's row: dragged into another category */
    soundRow(sound: ISoundboardSound, key: number) {
      return {
        draggable: enabled,
        "data-layout-sound": sound.id,
        "data-dragging": (drag?.kind === "sound" && drag.id === sound.id) || undefined,
        "aria-keyshortcuts": enabled ? "Alt+ArrowUp Alt+ArrowDown" : undefined,
        onDragStart(event: DragEvent<HTMLElement>) {
          if (!enabled) return;
          event.dataTransfer.setData(SOUND_DRAG_TYPE, String(sound.id));
          event.dataTransfer.effectAllowed = "move";
          setDrag({ kind: "sound", id: sound.id, over: null });
        },
        onDragEnd: end,
        onKeyDown(event: KeyboardEvent<HTMLElement>) {
          const step = arrowStep(event);
          if (!enabled || step === null || event.target !== event.currentTarget) return;
          event.preventDefault();
          const target = order[order.indexOf(key) + step];
          if (target === undefined) return;
          moveSound(sound.id, target);
          focusMoved(event, `[data-layout-sound="${sound.id}"]`);
        },
      };
    },

    /** a category's header: dragged to move the category */
    categoryHeader(key: number) {
      return {
        draggable: enabled,
        "data-layout-category": key,
        "aria-keyshortcuts": enabled ? "Alt+ArrowUp Alt+ArrowDown" : undefined,
        onDragStart(event: DragEvent<HTMLElement>) {
          if (!enabled) return;
          event.dataTransfer.setData(SOUND_CATEGORY_DRAG_TYPE, String(key));
          event.dataTransfer.effectAllowed = "move";
          setDrag({ kind: "category", key, over: null });
        },
        onDragEnd: end,
        onKeyDown(event: KeyboardEvent<HTMLElement>) {
          const step = arrowStep(event);
          if (!enabled || step === null) return;
          event.preventDefault();
          placeCategories(moveBy(order, key, step));
          focusMoved(event, `[data-layout-category="${key}"] [data-category-grip]`);
        },
      };
    },

    /** a category's whole section: where a sound drops into it, and a category before or after it */
    section(key: number) {
      const soundOver = drag?.kind === "sound" && drag.over === key;
      const categoryOver = drag?.kind === "category" && drag.key !== key && drag.over?.key === key ? drag.over : null;
      return {
        "data-drop-into": soundOver || undefined,
        "data-dragging": (drag?.kind === "category" && drag.key === key) || undefined,
        "data-drop-side": categoryOver ? (categoryOver.after ? "after" : "before") : undefined,
        onDragOver(event: DragEvent<HTMLElement>) {
          if (draggingSound(event)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            if (drag?.kind === "sound" && drag.over !== key) setDrag({ ...drag, over: key });
          } else if (draggingCategory(event)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            const next = drag!.kind === "category" && drag!.key === key ? null : { key, after: lowerHalf(event) };
            setDrag((current) =>
              current?.kind === "category" && (current.over?.key !== next?.key || current.over?.after !== next?.after)
                ? { ...current, over: next }
                : current,
            );
          }
        },
        onDrop(event: DragEvent<HTMLElement>) {
          if (draggingSound(event)) {
            event.preventDefault();
            const soundId = (drag as { id: number }).id;
            end();
            moveSound(soundId, key);
          } else if (draggingCategory(event)) {
            event.preventDefault();
            const moved = (drag as { key: number }).key;
            end();
            placeCategories(moveBeside(order, moved, key, lowerHalf(event)));
          }
        },
      };
    },
  };
}
