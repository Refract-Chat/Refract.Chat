import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import type { ChannelLayoutSection, IChannel, IChannelCategory } from "@refract-chat/sdk";
import { CATEGORY_ORDER_DRAG_TYPE, CHANNEL_ORDER_DRAG_TYPE, moveBeside, moveBy } from "../lib/shell";
import { moveChannel, sameDropTarget, stepChannelTarget, type ChannelDropTarget } from "../lib/channelLayout";
import { channelActions } from "../lib/channelActions";

type Sections = ChannelLayoutSection<IChannel, IChannelCategory>[];

type LayoutDrag =
  | { kind: "channel"; id: number; over: ChannelDropTarget | null }
  | { kind: "category"; id: number; over: { id: number; after: boolean } | null };

const lowerHalf = (event: DragEvent<HTMLElement>) => {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY > bounds.top + bounds.height / 2;
};

const arrowStep = (event: KeyboardEvent<HTMLElement>): -1 | 1 | null =>
  event.altKey && event.key === "ArrowUp" ? -1 : event.altKey && event.key === "ArrowDown" ? 1 : null;

/** after a move from the keyboard, focus what moved once it is drawn in its new place */
const focusMoved = (event: KeyboardEvent<HTMLElement>, selector: string) => {
  const root = event.currentTarget.closest("[data-channel-layout]") ?? document;
  requestAnimationFrame(() => root.querySelector<HTMLElement>(selector)?.focus());
};

/**
 * Dragging channels and categories to new places, the same in the sidebar and
 * Server Settings -> Channels. A channel drops beside another or into a
 * category (on its header); a category drops before or after another one's
 * whole block, taking its channels with it. Alt and the arrow keys do the
 * same from the keyboard.
 *
 * `sections` holds every channel the client knows, so a move keeps the ones
 * not drawn; `shown` is what is on screen, which the arrow keys step over.
 *
 * The drag and drop handlers answer whether they took the event, so a view
 * can pass on what they leave, like a call member dropped on a voice channel.
 */
export function useChannelLayoutDrag({
  enabled,
  sections,
  shown = sections,
  onMovedInto,
}: {
  enabled: boolean;
  sections: Sections;
  shown?: Sections;
  /** a channel was moved into this category (null: into none) */
  onMovedInto?: (categoryId: number | null) => void;
}) {
  const { reorderChannels, reorderCategories } = channelActions;
  const [drag, setDrag] = useState<LayoutDrag | null>(null);
  // Set a frame after a channel drag starts, not in dragstart: changing the page
  // while the browser starts the drag can cancel it.
  const [channelDragging, setChannelDragging] = useState(false);
  const channelDragFrame = useRef<number | null>(null);
  const cancelChannelDragFrame = () => {
    if (channelDragFrame.current !== null) cancelAnimationFrame(channelDragFrame.current);
    channelDragFrame.current = null;
  };
  useEffect(() => cancelChannelDragFrame, []);
  const categories = sections.flatMap((section) => (section.category ? [section.category] : []));

  const placeChannel = (channelId: number, target: ChannelDropTarget) => {
    const next = moveChannel(sections, channelId, target);
    if (!next) return;
    void reorderChannels(next);
    onMovedInto?.(next.find((channel) => channel.id === channelId)?.categoryId ?? null);
  };
  const placeCategories = (ids: number[]) => {
    if (ids.every((id, index) => categories[index]?.id === id)) return;
    const byId = new Map(categories.map((category) => [category.id, category]));
    void reorderCategories(ids.map((id) => byId.get(id)!));
  };

  const draggingChannel = (event: DragEvent<HTMLElement>) =>
    enabled && drag?.kind === "channel" && event.dataTransfer.types.includes(CHANNEL_ORDER_DRAG_TYPE);
  const draggingCategory = (event: DragEvent<HTMLElement>) =>
    enabled && drag?.kind === "category" && event.dataTransfer.types.includes(CATEGORY_ORDER_DRAG_TYPE);
  const overChannelTarget = (target: ChannelDropTarget) =>
    setDrag((current) =>
      current?.kind === "channel" && !sameDropTarget(current.over, target) ? { ...current, over: target } : current,
    );
  const end = () => {
    cancelChannelDragFrame();
    setDrag(null);
    setChannelDragging(false);
  };

  /** a channel dragged here goes last in the category (null: in none) */
  const intoSection = (categoryId: number | null) => ({
    "data-drop-into":
      (drag?.kind === "channel" && drag.over && "into" in drag.over && drag.over.into === categoryId) || undefined,
    onDragOver(event: DragEvent<HTMLElement>): boolean {
      if (!draggingChannel(event)) return false;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      overChannelTarget({ into: categoryId });
      return true;
    },
    onDrop(event: DragEvent<HTMLElement>): boolean {
      if (!draggingChannel(event)) return false;
      event.preventDefault();
      event.stopPropagation();
      const movedId = drag!.id;
      end();
      placeChannel(movedId, { into: categoryId });
      return true;
    },
  });

  return {
    /** a channel drag has started, so a view can reveal somewhere to drop it out of every category */
    channelDragging,

    /** a channel's row: dragged to a new place, and somewhere to drop another beside it */
    channelRow(channel: IChannel) {
      const over =
        drag?.kind === "channel" &&
        drag.id !== channel.id &&
        drag.over &&
        "beside" in drag.over &&
        drag.over.beside === channel.id
          ? drag.over
          : null;
      return {
        draggable: enabled,
        "data-layout-channel": channel.id,
        "data-dragging": (drag?.kind === "channel" && drag.id === channel.id) || undefined,
        "data-drop-side": over ? (over.after ? "after" : "before") : undefined,
        "aria-keyshortcuts": enabled ? "Alt+ArrowUp Alt+ArrowDown" : undefined,
        onDragStart(event: DragEvent<HTMLElement>) {
          if (!enabled) return;
          event.dataTransfer.setData(CHANNEL_ORDER_DRAG_TYPE, String(channel.id));
          event.dataTransfer.effectAllowed = "move";
          setDrag({ kind: "channel", id: channel.id, over: null });
          cancelChannelDragFrame();
          channelDragFrame.current = requestAnimationFrame(() => {
            channelDragFrame.current = null;
            setChannelDragging(true);
          });
        },
        onDragEnd: end,
        onDragOver(event: DragEvent<HTMLElement>): boolean {
          if (!draggingChannel(event)) return false;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          overChannelTarget({ beside: channel.id, after: lowerHalf(event) });
          return true;
        },
        onDrop(event: DragEvent<HTMLElement>): boolean {
          if (!draggingChannel(event)) return false;
          event.preventDefault();
          event.stopPropagation();
          const movedId = drag!.id;
          end();
          placeChannel(movedId, { beside: channel.id, after: lowerHalf(event) });
          return true;
        },
        onKeyDown(event: KeyboardEvent<HTMLElement>) {
          const step = arrowStep(event);
          if (!enabled || step === null) return;
          event.preventDefault();
          const target = stepChannelTarget(shown, channel.id, step);
          if (!target) return;
          placeChannel(channel.id, target);
          // moving the row in the page can take focus with it
          focusMoved(event, `[data-layout-channel="${channel.id}"]`);
        },
      };
    },

    /** a category's header: dragged to move the category, and where a channel drops into it */
    categoryHeader(category: IChannelCategory) {
      return {
        ...intoSection(category.id),
        draggable: enabled,
        "data-layout-category": category.id,
        onDragStart(event: DragEvent<HTMLElement>) {
          if (!enabled) return;
          event.dataTransfer.setData(CATEGORY_ORDER_DRAG_TYPE, String(category.id));
          event.dataTransfer.effectAllowed = "move";
          setDrag({ kind: "category", id: category.id, over: null });
        },
        onDragEnd: end,
        onKeyDown(event: KeyboardEvent<HTMLElement>) {
          const step = arrowStep(event);
          if (!enabled || step === null) return;
          event.preventDefault();
          placeCategories(
            moveBy(
              categories.map((each) => each.id),
              category.id,
              step,
            ),
          );
          focusMoved(event, `[data-layout-category="${category.id}"] button`);
        },
      };
    },

    /** a category's header and channels together: where a dragged category drops before or after */
    categoryBlock(category: IChannelCategory) {
      const over =
        drag?.kind === "category" && drag.id !== category.id && drag.over?.id === category.id ? drag.over : null;
      return {
        "data-dragging": (drag?.kind === "category" && drag.id === category.id) || undefined,
        "data-drop-side": over ? (over.after ? "after" : "before") : undefined,
        onDragOver(event: DragEvent<HTMLElement>) {
          if (!draggingCategory(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const next = drag!.id === category.id ? null : { id: category.id, after: lowerHalf(event) };
          setDrag((current) =>
            current?.kind === "category" && (current.over?.id !== next?.id || current.over?.after !== next?.after)
              ? { ...current, over: next }
              : current,
          );
        },
        onDrop(event: DragEvent<HTMLElement>) {
          if (!draggingCategory(event)) return;
          event.preventDefault();
          event.stopPropagation();
          const movedId = drag!.id;
          end();
          placeCategories(
            moveBeside(
              categories.map((each) => each.id),
              movedId,
              category.id,
              lowerHalf(event),
            ),
          );
        },
      };
    },

    /** somewhere to drop a channel into a category with no row to drop beside, or out of every category */
    intoSection,
  };
}
