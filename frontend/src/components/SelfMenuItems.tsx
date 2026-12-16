import { Copy, Hash, Pencil, User as UserIcon } from "lucide-react";

import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "./ui/context-menu";
import { openServerAction } from "./ServerActionDialogs";
import { useServer } from "../hooks/useServers";
import { serverMemberStore } from "../lib/stores/serverMemberStore";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { copyToClipboard } from "../lib/clipboard";

/** Copying someone's username or ID (their GUID, as the API names them), the same wherever they are listed. */
export function CopyUserSubmenu({ userGuid, displayName }: { userGuid: string | undefined; displayName: string }) {
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="cursor-pointer">
        <Copy size={16} />
        Copy
      </ContextMenuSubTrigger>

      <ContextMenuSubContent className="w-44">
        <ContextMenuItem onClick={() => void copyToClipboard(displayName, "Username")} className="cursor-pointer">
          <UserIcon size={16} />
          Username
        </ContextMenuItem>

        {userGuid && (
          <ContextMenuItem onClick={() => void copyToClipboard(userGuid, "User ID")} className="cursor-pointer">
            <Hash size={16} />
            User ID
          </ContextMenuItem>
        )}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

interface SelfMenuItemsProps {
  /** the server you are listed in; offers your nickname there */
  serverId?: number;
  onViewProfile: () => void;
}

/**
 * What you can do from your own row, wherever you are listed.
 *
 * Everything aimed at someone else - friendship, muting, moderation - makes no
 * sense pointed at yourself, so this is the whole menu outside a call and the
 * tail of it inside one. Your own nickname needs no permission, so it is
 * offered in any server you are a member of.
 */
export function SelfMenuItems({ serverId, onViewProfile }: SelfMenuItemsProps) {
  const server = useServer(serverId);
  const currentUser = useCurrentUser();
  if (!currentUser) return null;

  return (
    <>
      <ContextMenuItem onClick={onViewProfile} className="cursor-pointer">
        <UserIcon size={16} />
        View Profile
      </ContextMenuItem>

      {server && (
        <ContextMenuItem
          onClick={() =>
            openServerAction({
              kind: "nickname",
              serverId: server.id,
              userId: currentUser.id,
              userGuid: currentUser.guid,
              username: currentUser.username,
              nickname: serverMemberStore.nickname(server.id, currentUser.id) ?? null,
            })
          }
          className="cursor-pointer">
          <Pencil size={16} />
          Change nickname
        </ContextMenuItem>
      )}

      <ContextMenuSeparator />

      <CopyUserSubmenu userGuid={currentUser.guid} displayName={currentUser.username} />
    </>
  );
}
