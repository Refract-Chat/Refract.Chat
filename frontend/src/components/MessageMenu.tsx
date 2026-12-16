import { useState, type ReactNode } from "react";
import { Link } from "lucide-react";
import { IMessage } from "@refract-chat/sdk";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./ui/context-menu";
import { useMessageActions, type MessageAction, type MessageActionHandlers } from "./useMessageActions";
import { copyToClipboard } from "../lib/clipboard";

interface MessageMenuProps {
  message: IMessage;
  /** whether it is pinned, as the list it is in knows */
  isPinned: boolean;
  handlers: MessageActionHandlers;
  /** receives the same action list the right-click menu renders */
  children: (actions: MessageAction[]) => ReactNode;
}

function linkAt(target: EventTarget): string | null {
  const anchor = target instanceof Element ? target.closest("a[href]") : null;
  return anchor instanceof HTMLAnchorElement ? anchor.href : null;
}

/**
 * Wraps a message row in its right-click menu, and hands the same action list
 * to the row so the hover toolbar can render a subset of it.
 *
 * Doing it here rather than in the row keeps the two surfaces provably in sync:
 * there is one call to `useMessageActions` per message, and both consumers read
 * its result.
 *
 * The menu replaces the browser's own, so a link right-clicked in the message
 * gets the "Copy link" that menu would have had. It is not one of the shared
 * actions: it belongs to the spot clicked, not to the message.
 */
export function MessageMenu({ message, isPinned, handlers, children }: MessageMenuProps) {
  const actions = useMessageActions(message, isPinned, handlers);
  // the link under the pointer as the menu opened
  const [link, setLink] = useState<string | null>(null);

  const ordinary = actions.filter((action) => !action.destructive);
  const destructive = actions.filter((action) => action.destructive);

  return (
    <ContextMenu>
      <ContextMenuTrigger
        onContextMenu={(event) => setLink(linkAt(event.target))}
        // a touch long-press opens the menu without a contextmenu event
        onPointerDown={(event) => {
          if (event.pointerType !== "mouse") setLink(linkAt(event.target));
        }}>
        {children(actions)}
      </ContextMenuTrigger>

      <ContextMenuContent className="w-56">
        {link && (
          <>
            <ContextMenuItem onClick={() => void copyToClipboard(link, "Link")} className="cursor-pointer">
              <Link size={16} />
              Copy link
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}

        {ordinary.map((action) => {
          const Icon = action.icon;
          return (
            <ContextMenuItem key={action.id} onClick={action.onSelect} className="cursor-pointer">
              <Icon size={16} />
              {action.label}
            </ContextMenuItem>
          );
        })}

        {destructive.length > 0 && ordinary.length > 0 && <ContextMenuSeparator />}

        {destructive.map((action) => {
          const Icon = action.icon;
          return (
            <ContextMenuItem
              key={action.id}
              onClick={action.onSelect}
              variant="destructive"
              className="cursor-pointer focus:bg-red-500/20 focus:text-red-400">
              <Icon size={16} />
              {action.label}
            </ContextMenuItem>
          );
        })}
      </ContextMenuContent>
    </ContextMenu>
  );
}
