import { serverVoiceUsers } from "@refract-chat/sdk";
import { useDisplayName } from "../../hooks/useDisplayName";
import { useLiveChannels } from "../../hooks/useLiveChannels";
import type { ServerRecord } from "../../lib/stores/serverStore";
import { UserAvatar } from "../UserAvatar";
import { TooltipContent } from "../ui/tooltip";
import { useServerChannels } from "../../hooks/useChannels";

const MAX_USERS = 5;

/** Live voice presence for a server, without navigating away from the current conversation. */
export function ServerUsersPreview({
  server,
  side = "bottom",
  description,
  hint,
}: {
  server: ServerRecord;
  side?: "top" | "bottom";
  description?: string;
  hint?: string;
}) {
  const serverChannels = useServerChannels(server.id);
  const getDisplayName = useDisplayName();
  const liveChannels = useLiveChannels();
  const users = serverVoiceUsers(
    liveChannels,
    server.id,
    serverChannels.filter((channel) => channel.serverId === server.id).map((channel) => channel.id),
  );
  if (!users.length) return null;

  const shown = users.slice(0, MAX_USERS);
  const remaining = users.length - shown.length;

  return (
    <TooltipContent
      side={side}
      sideOffset={8}
      collisionPadding={12}
      className="w-60 max-w-[calc(100vw-24px)] rounded-xl border border-border bg-popover p-3 text-left text-popover-foreground shadow-xl">
      <p className="truncate text-sm font-semibold">{server.name}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{users.length} connected in voice</p>
      {shown.length > 0 && (
        <ul className="mt-3 space-y-2" aria-label="Connected users">
          {shown.map((user) => {
            const name = getDisplayName(user.id, server.id, user.username);
            return (
              <li key={user.id} data-server-preview-user={user.id} className="flex items-center gap-2">
                <div aria-hidden="true" className="shrink-0">
                  <UserAvatar userId={user.id} name={name} size="sm" />
                </div>
                <span className="min-w-0 truncate text-sm">{name}</span>
              </li>
            );
          })}
        </ul>
      )}
      {remaining > 0 && <p className="mt-2 text-xs text-muted-foreground">... +{remaining} more!</p>}
      {description && <p className="mt-2 text-xs text-muted-foreground">{description}</p>}
      {hint && <p className="mt-2 text-xs text-muted-foreground">{hint}</p>}
    </TooltipContent>
  );
}
