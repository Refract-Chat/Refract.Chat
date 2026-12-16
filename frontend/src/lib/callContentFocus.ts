/** Explicitly chosen call content, retained until its channel and media are on screen. */
export type CallContentTarget =
  | { kind: "activity"; sessionId: string }
  | { kind: "camera" | "screen"; identity: string };

export type CallContentRequest = CallContentTarget & { channelId: number; requestId: number };

let request: CallContentRequest | null = null;
let sequence = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export const callContentFocus = {
  get: () => request,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  request(channelId: number, target: CallContentTarget) {
    request = { ...target, channelId, requestId: ++sequence };
    emit();
  },
  clear(requestId: number) {
    if (request?.requestId !== requestId) return;
    request = null;
    emit();
  },
  reset() {
    if (!request) return;
    request = null;
    emit();
  },
};
