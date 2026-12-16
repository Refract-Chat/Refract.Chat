import type { IMessage } from "@refract-chat/sdk";

/**
 * What the header of a run says of sending it, beside its time, for every
 * message under it: "Sending..." while our own server hasn't taken one yet,
 * "Failed to send" if any couldn't be. Which ones is told by their own text
 * (italic, or rose). Where a message stands at other instances, and one our
 * instance holds for another, is shown by its mark at the right instead.
 */
export function MessageRunSendStatus({ messages }: { messages: readonly IMessage[] }) {
  const sending = messages.some((message) => message.isPending && !message.queued);
  const failed = messages.some((message) => message.isFailed && !message.queued);
  return (
    <>
      {sending && <span className="ml-1 text-[11px] italic text-yellow-300">Sending...</span>}
      {failed && <span className="ml-1 text-[11px] text-rose-400">Failed to send</span>}
    </>
  );
}
