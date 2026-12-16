import { MAX_NICKNAME_LENGTH } from "@refract-chat/sdk";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { describeRoleError } from "../lib/roles";
import { useServer } from "../hooks/useServers";
import { useServerCategories } from "../hooks/useChannels";
import { channelActions } from "../lib/channelActions";
import { serverActions } from "../lib/serverActions";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { AddChannelDialog } from "./AddChannelDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { InvitePeopleDialog } from "./InvitePeopleDialog";
import { LeaveServerDialog } from "./LeaveServerDialog";
import { NameDialog } from "./NameDialog";
import { TransferOwnershipDialog } from "./TransferOwnershipDialog";

export type ServerActionRequest =
  | { kind: "invite"; serverId: number }
  | { kind: "leave"; serverId: number }
  | { kind: "createChannel"; serverId: number; categoryId: number | null }
  | { kind: "createCategory"; serverId: number }
  | { kind: "renameCategory"; categoryId: number; name: string }
  | { kind: "deleteCategory"; categoryId: number; name: string }
  | { kind: "deleteChannel"; channelId: number; name: string }
  | { kind: "duplicateChannel"; channelId: number; name: string }
  | { kind: "nickname"; serverId: number; userId: number; userGuid: string; username: string; nickname: string | null }
  | { kind: "transfer"; serverId: number; leaveAfterwards?: boolean };

let showRequest: ((request: ServerActionRequest) => void) | null = null;

/**
 * Open one of the dialogs behind the server, channel and category menus.
 *
 * Shaped like `openModeration`: the menus are many and short-lived - one per
 * server icon, one per channel row - and a dialog mounted inside one would go
 * when the menu closes. The single `<ServerActionDialogs />` renders them.
 */
export function openServerAction(request: ServerActionRequest) {
  showRequest?.(request);
}

/** the dialogs opened through `openServerAction` */
export function ServerActionDialogs() {
  const { createChannel, createCategory, renameCategory, deleteCategory, deleteChannel, duplicateChannel } =
    channelActions;
  const currentUser = useCurrentUser();
  const [request, setRequest] = useState<ServerActionRequest | null>(null);
  const categories = useServerCategories(request?.kind === "createChannel" ? request.serverId : null);

  useEffect(() => {
    showRequest = setRequest;
    return () => {
      showRequest = null;
    };
  }, []);

  const close = (open: boolean) => {
    if (!open) setRequest(null);
  };

  const server = useServer(request && "serverId" in request ? request.serverId : null);

  return (
    <>
      <InvitePeopleDialog server={request?.kind === "invite" ? server : undefined} onOpenChange={close} />

      <LeaveServerDialog server={request?.kind === "leave" ? server : undefined} onOpenChange={close} />

      <AddChannelDialog
        open={request?.kind === "createChannel"}
        onOpenChange={close}
        categoryName={
          request?.kind === "createChannel"
            ? categories.find((category) => category.id === request.categoryId)?.name
            : undefined
        }
        onCreateChannel={(name, type, access) =>
          request?.kind === "createChannel"
            ? createChannel(request.serverId, request.categoryId, name, type, access)
            : undefined
        }
      />

      <NameDialog
        open={request?.kind === "createCategory"}
        onOpenChange={close}
        title="Create Category"
        label="Category name"
        placeholder="New category"
        confirmText="Create Category"
        onSubmit={async (name) => {
          if (request?.kind === "createCategory") await createCategory(request.serverId, name);
        }}
      />

      <NameDialog
        open={request?.kind === "renameCategory"}
        onOpenChange={close}
        title="Rename Category"
        label="Category name"
        initialValue={request?.kind === "renameCategory" ? request.name : ""}
        confirmText="Save"
        onSubmit={async (name) => {
          if (request?.kind === "renameCategory") await renameCategory(request.categoryId, name);
        }}
      />

      <ConfirmDialog
        open={request?.kind === "deleteCategory"}
        onOpenChange={close}
        title={`Delete ${request?.kind === "deleteCategory" ? request.name : "category"}?`}
        description="Its channels stay, moved out of any category."
        confirmText="Delete Category"
        onConfirm={() => {
          if (request?.kind !== "deleteCategory") return;
          const { categoryId, name } = request;
          deleteCategory(categoryId).then(
            () => toast.success(`Deleted ${name}`),
            (error) => toast.error(describeRoleError(error, "Couldn't delete the category.")),
          );
        }}
      />

      <TransferOwnershipDialog
        server={request?.kind === "transfer" ? server : undefined}
        leaveAfterwards={request?.kind === "transfer" ? !!request.leaveAfterwards : false}
        onOpenChange={close}
      />

      <NameDialog
        open={request?.kind === "duplicateChannel"}
        onOpenChange={close}
        title="Duplicate Channel"
        description="A copy with the same category, topic, limits and permissions. Nothing said in it is copied."
        label="Name of the copy"
        maxLength={100}
        initialValue={request?.kind === "duplicateChannel" ? request.name : ""}
        confirmText="Duplicate"
        onSubmit={async (name) => {
          if (request?.kind !== "duplicateChannel") return;
          const copy = await duplicateChannel(request.channelId, name);
          // made, not opened: where they are stays put
          if (copy) toast.success(`Made #${copy.name}`);
        }}
      />

      <NameDialog
        open={request?.kind === "nickname"}
        onOpenChange={close}
        title={
          request?.kind === "nickname" && request.userId !== currentUser?.id
            ? `Change ${request.username}'s nickname`
            : "Change your nickname"
        }
        description={
          request?.kind === "nickname"
            ? `Shown in ${server?.name ?? "this server"} only. Leave it empty to use the username.`
            : undefined
        }
        label="Nickname"
        maxLength={MAX_NICKNAME_LENGTH}
        allowEmpty
        placeholder={request?.kind === "nickname" ? request.username : undefined}
        initialValue={request?.kind === "nickname" ? (request.nickname ?? "") : ""}
        confirmText="Save"
        onSubmit={async (name) => {
          if (request?.kind !== "nickname") return;
          await serverActions.setNickname(
            request.serverId,
            { id: request.userId, guid: request.userGuid },
            name || null,
          );
        }}
      />

      <ConfirmDialog
        open={request?.kind === "deleteChannel"}
        onOpenChange={close}
        title={`Delete #${request?.kind === "deleteChannel" ? request.name : "channel"}?`}
        description="The channel and everything in it are removed for everyone. This can't be undone."
        confirmText="Delete Channel"
        onConfirm={() => {
          if (request?.kind !== "deleteChannel") return;
          const { channelId, name } = request;
          deleteChannel(channelId).then(
            () => toast.success(`Deleted #${name}`),
            (error) => toast.error(describeRoleError(error, "Couldn't delete the channel.")),
          );
        }}
      />
    </>
  );
}
