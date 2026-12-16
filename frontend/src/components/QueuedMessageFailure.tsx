import { useState } from "react";
import { toast } from "sonner";
import { toApiErrorResponse, type IMessage, type IQueuedMessage } from "@refract-chat/sdk";

import { messageActions } from "../lib/messageActions";

/**
 * Under a message our instance gave up on sending to another (it couldn't be
 * reached for too long, or refused the message): why, and what its writer can
 * do about it. A warning, so it stays visible rather than behind a hover.
 */
export function QueuedMessageFailure({ message, queued }: { message: IMessage; queued: IQueuedMessage }) {
  const [busy, setBusy] = useState(false);
  const run = (work: () => Promise<void>, failure: string) => async () => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast.error(toApiErrorResponse(error).message || failure);
    } finally {
      setBusy(false);
    }
  };
  // sized here: a button doesn't take its font size from the line it sits in
  const action = "text-[11px] font-medium underline underline-offset-2 hover:text-rose-200 disabled:opacity-50";
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] not-italic text-rose-300" data-queued-failure>
      <span>Not sent{queued.message ? `: ${queued.message}` : "."}</span>
      {queued.nonce && (
        <button
          type="button"
          disabled={busy}
          className={action}
          onClick={run(
            () => messageActions.resendQueued(message.channelId, message),
            "Couldn't send that message. Try again.",
          )}>
          Send again
        </button>
      )}
      <button
        type="button"
        disabled={busy}
        className={action}
        onClick={run(
          () => messageActions.discardQueued(message.channelId, message),
          "Couldn't discard that message. Try again.",
        )}>
        Discard
      </button>
    </p>
  );
}
