import { isApiErrorResponse, type IFriendship } from "@refract-chat/sdk";
import { toast } from "sonner";
import { friendActions } from "../../lib/friendActions";
import { conversationActions } from "../../lib/conversationActions";
import { requestComposerFocus } from "../../lib/composerFocus";
import { useShell } from "./ShellContext";

const nameOf = (request: IFriendship) => request.user?.displayName || request.user?.username || "them";

/**
 * Answering friend requests from the friends home. Each says how it went, and
 * a failure is passed on as well so the card that asked can be used again.
 */
export function useFriendRequestActions() {
  const { getOrCreatePrivateChannel } = conversationActions;
  const { acceptFriendRequest, rejectFriendRequest, cancelFriendRequest } = friendActions;
  const shell = useShell();
  const fail = (error: unknown, fallback: string) => {
    toast.error(isApiErrorResponse(error) && error.message ? error.message : fallback);
    throw error;
  };

  /** with `chat`, straight on to your conversation with them, ready to type in */
  const accept = async (request: IFriendship, chat = false) => {
    await acceptFriendRequest(request.id).catch((error) => fail(error, "Could not accept the friend request."));
    if (!chat) {
      toast.success(`You and ${nameOf(request)} are now friends`);
      return;
    }
    // they are a friend by now whatever happens here, so this failing says so
    try {
      const channelId = await getOrCreatePrivateChannel([request.user]);
      if (channelId === null) throw new Error("no direct message channel");
      shell.openChannel(channelId, null);
      requestComposerFocus(channelId);
    } catch {
      toast.error(`You and ${nameOf(request)} are now friends, but the chat didn't open. Try again from your friends.`);
    }
  };

  const reject = (request: IFriendship) =>
    rejectFriendRequest(request.id).catch((error) => fail(error, "Could not decline the friend request."));

  const cancel = (request: IFriendship) =>
    cancelFriendRequest(request.id).then(
      () => void toast.success(`Friend request to ${nameOf(request)} withdrawn`),
      (error) => fail(error, "Could not cancel the friend request."),
    );

  return { accept, reject, cancel };
}
