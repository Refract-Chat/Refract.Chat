/**
 * Who is watching whose screen share.
 *
 * LiveKit does not tell a sharer who receives their stream, and voice tokens
 * do not let participants change their own attributes, so each client says
 * what it is watching over the call's data channel instead. The server stamps
 * a data packet with its sender's identity, so nobody can claim to be watching
 * on someone else's behalf.
 *
 * Every message carries the sender's whole list rather than a change to it, so
 * a lost or reordered message is corrected by the next one.
 */

export const STREAM_VIEWERS_TOPIC = "refract.stream-viewers";

/** far more than a call shares at once; a longer list is not from this app */
const MAX_WATCHING = 64;
const MAX_IDENTITY_LENGTH = 128;
const MAX_PAYLOAD_BYTES = 16 * 1024;

export interface WatchingMessage {
  /** identities of the sharers the sender is watching */
  watching: string[];
  /** the sender has just joined or reconnected, and asks everyone for theirs */
  sync?: boolean;
  /** a reply to a sync request, not a new decision to start or stop watching */
  snapshot?: boolean;
}

export function encodeWatching(message: WatchingMessage): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify(message.sync || message.snapshot ? message : { watching: message.watching }),
  );
}

/** null for anything that is not a well-formed message; peers can send what they like */
export function decodeWatching(payload: Uint8Array): WatchingMessage | null {
  if (payload.byteLength > MAX_PAYLOAD_BYTES) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const { watching, sync, snapshot } = parsed as Record<string, unknown>;
  if (!Array.isArray(watching) || watching.length > MAX_WATCHING) return null;
  const valid = watching.every(
    (identity) => typeof identity === "string" && identity.length > 0 && identity.length <= MAX_IDENTITY_LENGTH,
  );
  if (!valid) return null;

  return {
    watching: [...new Set(watching as string[])],
    sync: sync === true,
    ...(snapshot === true ? { snapshot: true } : {}),
  };
}

/**
 * Turn what each viewer says they watch into who watches each sharer.
 *
 * Only people still in the call count, on either side, and nobody watches
 * themselves. Viewers keep the order of `present`, so the icons stay put
 * rather than shuffling each time someone starts or stops watching.
 */
export function viewersBySharer(
  watchingByViewer: ReadonlyMap<string, readonly string[]>,
  present: readonly string[],
): Record<string, string[]> {
  const inCall = new Set(present);
  const result: Record<string, string[]> = {};

  for (const viewer of present) {
    for (const sharer of watchingByViewer.get(viewer) ?? []) {
      if (sharer === viewer || !inCall.has(sharer)) continue;
      (result[sharer] ??= []).push(viewer);
    }
  }

  return result;
}

export const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

export function sameViewers(a: Record<string, string[]>, b: Record<string, string[]>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameList(a[key], b[key]));
}

/**
 * Where a stream is drawn: in the page (the stage, a tile in the strip, the
 * compact rail), or by the floating player, which draws it whenever the page
 * does not.
 */
export type ShownWhere = "page" | "floating";

/**
 * Whose streams are on screen here right now, counted per place that draws
 * one. Calls subscribe to every share automatically, so being subscribed alone
 * would count everyone in the call as watching, including someone reading a
 * channel elsewhere.
 */
export class ShownStreams {
  private counts: Record<ShownWhere, Map<string, number>> = { page: new Map(), floating: new Map() };
  private listeners = new Set<() => void>();

  /** mark a sharer's stream as drawn; the returned function takes it back, once */
  show(identity: string, where: ShownWhere = "page"): () => void {
    const counts = this.counts[where];
    counts.set(identity, (counts.get(identity) ?? 0) + 1);
    this.notify();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (counts.get(identity) ?? 1) - 1;
      if (remaining > 0) counts.set(identity, remaining);
      else counts.delete(identity);
      this.notify();
    };
  }

  /** drawn anywhere, the floating player included: this client is watching it */
  has(identity: string): boolean {
    return this.counts.page.has(identity) || this.counts.floating.has(identity);
  }

  /** drawn in the page itself, so the floating player has no need to */
  onPage(identity: string): boolean {
    return this.counts.page.has(identity);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }
}

export const shownStreams = new ShownStreams();
