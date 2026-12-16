/**
 * A name for one send, given to the server with the message and again with any
 * retry of it. A channel on another instance then stores the message once
 * however often it is sent, and our own instance can hold it for one that
 * can't be reached and find it again. It only has to differ from this
 * person's other sends; it is not a secret.
 */
export function newSendNonce(): string {
  const part = () =>
    Math.floor(Math.random() * 0x100000000)
      .toString(16)
      .padStart(8, "0");
  return `${Date.now().toString(16)}-${part()}${part()}`;
}
