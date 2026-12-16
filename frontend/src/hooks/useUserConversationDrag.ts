import { useRef, type HTMLAttributes } from "react";
import { useCurrentUser } from "./useCurrentUser";
import type { Person } from "../lib/conversationActions";
import { startConversationDrag } from "../lib/shell";

/** Opt-in user rows carry a DM request, including drags started on their avatar image. */
export function useUserConversationDrag(person: Person | null): HTMLAttributes<HTMLElement> {
  const currentUser = useCurrentUser();
  const dragging = useRef(false);
  const suppressClickUntil = useRef(0);
  const allowed = !!person && person.id !== currentUser?.id;

  return {
    draggable: allowed,
    onDragStartCapture: (event) => {
      if (!allowed || !person) {
        event.preventDefault();
        return;
      }
      dragging.current = true;
      // An <img> supplies URL/HTML by default. The target should receive the
      // conversation request even when the gesture begins on that image.
      event.dataTransfer.clearData();
      startConversationDrag(event, { kind: "user", userId: person.id, userGuid: person.guid });
      const bounds = event.currentTarget.getBoundingClientRect();
      event.dataTransfer.setDragImage(event.currentTarget, event.clientX - bounds.left, event.clientY - bounds.top);
    },
    onDragEndCapture: () => {
      dragging.current = false;
      suppressClickUntil.current = Date.now() + 250;
    },
    onClickCapture: (event) => {
      if (!dragging.current && Date.now() >= suppressClickUntil.current) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
