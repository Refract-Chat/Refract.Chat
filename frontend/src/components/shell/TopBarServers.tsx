import { useState, useSyncExternalStore } from "react";
import { Star } from "lucide-react";
import { useServerFavourites } from "../../hooks/useServerFavourites";
import { ServerGlyph } from "../ServerGlyph";
import { ServerMenu } from "../ServerMenu";
import { UnreadBadge } from "../UnreadBadge";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { moveBeside, moveBy, TOP_BAR_SERVER_DRAG_TYPE } from "../../lib/shell";
import { useShell } from "./ShellContext";
import {
  ServerActivityAnchor,
  describeServerActivity,
  useServerActivityLookup,
  useOtherVoiceActivity,
} from "./ServerActivityBadges";
import { ServerUsersPreview } from "./ServerUsersPreview";
import { useServers } from "../../hooks/useServers";
import type { ServerRecord } from "../../lib/stores/serverStore";
import { useSelectedServerId } from "../../hooks/useSelection";
import { useUnreadPart } from "../../hooks/useUnread";

// beyond this many, the rest wait in a menu rather than squeeze the command bar
const MAX_INLINE = 5;
// the width at which the header gives up its spare room (shell.css); every pin goes in the menu
const NARROW_QUERY = "(max-width: 540px)";

function subscribeNarrow(onChange: () => void) {
  const media = window.matchMedia(NARROW_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/**
 * The favourite servers, pinned to the top bar, at the start of the
 * account actions. Being part of that group, the header measures them with
 * it: a navigation dock snapped to the right of the command bar keeps the lane
 * between the two, and the command bar narrows or wraps to make room.
 *
 * Reordered by dragging one onto another, with Alt and the arrow keys, or from
 * the server's menu (which also reaches the ones waiting in the overflow menu).
 */
export function TopBarServers() {
  const unreadByServer = useUnreadPart("unreadByServer");
  const mentionsByServer = useUnreadPart("mentionsByServer");
  const selectedServerId = useSelectedServerId();
  const servers = useServers();
  const favourites = useServerFavourites();
  const { page, openServer } = useShell();
  const activityOf = useServerActivityLookup();
  const hasOtherVoiceUsers = useOtherVoiceActivity();
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW_QUERY).matches);
  // the pin being dragged, and where it would land
  const [drag, setDrag] = useState<{ id: number; overId: number | null; after: boolean } | null>(null);
  // in favourites order, without any server since left
  const pinned = favourites.ids
    .map((id) => servers.find((server) => server.id === id))
    .filter((server): server is ServerRecord => !!server);
  if (!pinned.length) return null;
  const order = pinned.map((server) => server.id);
  // reordering also forgets any server since left
  const reorder = (next: number[]) => {
    if (next !== order) favourites.reorder(next);
  };
  const inline = pinned.slice(0, narrow ? 0 : MAX_INLINE);
  const overflow = pinned.slice(inline.length);
  const isOpen = (server: ServerRecord) => page === "conversation" && selectedServerId === server.id;
  const describe = (server: ServerRecord) => {
    const unread = unreadByServer[server.id] ?? 0;
    const mentions = mentionsByServer[server.id] ?? 0;
    return [
      describeServerActivity(activityOf(server.id)),
      mentions ? `${mentions} mentions` : unread ? `${unread} unread` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <div className="shell-top-bar-servers" role="group" aria-label="Servers on the top bar">
      {inline.map((server) => (
        <Tooltip key={server.id} delayDuration={250}>
          <ServerMenu server={server}>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="shell-icon-button shell-top-bar-server relative"
                data-top-bar-server={server.id}
                data-voice-occupied={hasOtherVoiceUsers(server.id) || undefined}
                aria-label={[server.name, describeServerActivity(activityOf(server.id))].filter(Boolean).join(", ")}
                aria-current={isOpen(server) ? "page" : undefined}
                aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                draggable
                data-dragging={drag?.id === server.id || undefined}
                data-drop-side={
                  drag && drag.overId === server.id && drag.id !== server.id
                    ? drag.after
                      ? "after"
                      : "before"
                    : undefined
                }
                onDragStart={(event) => {
                  event.dataTransfer.setData(TOP_BAR_SERVER_DRAG_TYPE, String(server.id));
                  event.dataTransfer.effectAllowed = "move";
                  setDrag({ id: server.id, overId: null, after: false });
                }}
                onDragOver={(event) => {
                  if (!drag || !event.dataTransfer.types.includes(TOP_BAR_SERVER_DRAG_TYPE)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  const bounds = event.currentTarget.getBoundingClientRect();
                  const after = event.clientX > bounds.left + bounds.width / 2;
                  if (drag.overId !== server.id || drag.after !== after) setDrag({ ...drag, overId: server.id, after });
                }}
                onDrop={(event) => {
                  const movedId = Number(event.dataTransfer.getData(TOP_BAR_SERVER_DRAG_TYPE)) || drag?.id;
                  if (!movedId) return;
                  event.preventDefault();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  reorder(moveBeside(order, movedId, server.id, event.clientX > bounds.left + bounds.width / 2));
                  setDrag(null);
                }}
                onDragEnd={() => setDrag(null)}
                onKeyDown={(event) => {
                  if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
                  event.preventDefault();
                  reorder(moveBy(order, server.id, event.key === "ArrowLeft" ? -1 : 1));
                  // moving the button in the page can take focus with it
                  requestAnimationFrame(() =>
                    document.querySelector<HTMLButtonElement>(`[data-top-bar-server="${server.id}"]`)?.focus(),
                  );
                }}
                onClick={() => openServer(server.id)}>
                <ServerActivityAnchor serverId={server.id}>
                  <ServerGlyph name={server.name} icon={server.icon} className="size-6 text-[9px]" />
                </ServerActivityAnchor>
                <UnreadBadge
                  count={unreadByServer[server.id] ?? 0}
                  mentions={mentionsByServer[server.id] ?? 0}
                  placement="corner"
                />
              </button>
            </TooltipTrigger>
          </ServerMenu>
          <ServerUsersPreview server={server} description={describe(server)} />
        </Tooltip>
      ))}
      {overflow.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="shell-icon-button shell-top-bar-more relative"
              aria-label={inline.length ? "More top bar servers" : "Top bar servers"}
              title={inline.length ? "More top bar servers" : "Top bar servers"}>
              <Star size={16} aria-hidden />
              <UnreadBadge
                count={overflow.reduce((count, server) => count + (unreadByServer[server.id] ?? 0), 0)}
                mentions={overflow.reduce((count, server) => count + (mentionsByServer[server.id] ?? 0), 0)}
                placement="corner"
              />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              Your favourite servers
            </DropdownMenuLabel>
            {overflow.map((server) => (
              <Tooltip key={server.id} delayDuration={250}>
                <ServerMenu server={server}>
                  <TooltipTrigger asChild>
                    <DropdownMenuItem
                      className="shell-top-bar-server cursor-pointer"
                      data-voice-occupied={hasOtherVoiceUsers(server.id) || undefined}
                      aria-current={isOpen(server) ? "page" : undefined}
                      onSelect={() => openServer(server.id)}>
                      <ServerActivityAnchor serverId={server.id}>
                        <ServerGlyph name={server.name} icon={server.icon} className="size-5 text-[8px]" />
                      </ServerActivityAnchor>
                      <span className="min-w-0 flex-1 truncate">{server.name}</span>
                      <UnreadBadge count={unreadByServer[server.id] ?? 0} mentions={mentionsByServer[server.id] ?? 0} />
                    </DropdownMenuItem>
                  </TooltipTrigger>
                </ServerMenu>
                <ServerUsersPreview server={server} description={describe(server)} />
              </Tooltip>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
