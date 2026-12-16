import { io, Socket } from "socket.io-client";
import type { SocketEventValue } from "./types/socket.js";
import { parseMobilePlatform, type IMobilePlatform } from "./types/const.js";

type Handler = (...args: any[]) => void;

// handshake refusals that mean "not right now"; socket.io doesn't retry any refusal by itself
const RETRYABLE_REFUSALS = new Set(["service_unavailable", "internal_server_error"]);
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

export class SocketManager {
  private socket: Socket | null = null;
  private _url: string | null = null;
  private _token: string | null = null;
  private mobilePlatform: IMobilePlatform | null | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;

  // listener registry — handlers registered here are replayed onto every new socket instance,
  // so on()/off() are safe to call before ensureConnected() or across reconnects
  private _listeners: Map<string, Set<Handler>> = new Map();
  private _anyListeners = new Set<(event: string, ...args: any[]) => void>();

  constructor(private readonly createSocket: typeof io = io) {}

  /** Native apps identify their OS before connecting; browsers are detected automatically. */
  setMobilePlatform(platform: IMobilePlatform | null): void {
    this.mobilePlatform = parseMobilePlatform(platform);
  }

  // no-op if already connected with same url+token; disconnects and reconnects if either changed
  ensureConnected(url: string, token: string): void {
    if ((this.socket?.connected || this.socket?.active) && this._url === url && this._token === token) {
      return;
    }

    this.disconnect();

    this._url = url;
    this._token = token;

    // An optional, client-reported timezone lets an instance aggregate broad
    // connection regions without sending addresses to a geolocation provider.
    let timezone: string | undefined;
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      // Embedded runtimes may not provide timezone data; connections still work.
    }

    const mobilePlatform = this.mobilePlatform === undefined ? browserMobilePlatform() : this.mobilePlatform;
    this.socket = this.createSocket(url, {
      path: "/api/socket.io",
      auth: { token, ...(timezone ? { timezone } : {}), ...(mobilePlatform ? { mobilePlatform } : {}) },
      transports: ["websocket", "polling"],
      // WebSocket-first alone never falls back when an intermediary refuses
      // its handshake. Try polling before starting the reconnect backoff.
      tryAllTransports: true,
    });

    this.socket.on("connect", () => this.cancelRetry());
    this.socket.on("disconnect", (reason: string) => {
      if (reason === "io server disconnect") this.scheduleRetry();
    });
    this.socket.on("connect_error", (error: Error) => {
      if (!this.socket?.active && RETRYABLE_REFUSALS.has(error.message)) this.scheduleRetry();
    });

    // replay all registered listeners onto the new socket instance
    this._listeners.forEach((handlers, event) => {
      handlers.forEach((handler) => this.socket!.on(event, handler));
    });
    this._anyListeners.forEach((handler) => this.socket!.onAny(handler));
  }

  // socket.io leaves a socket closed after the server drops or refuses it, which would otherwise
  // keep the client signed in with no live connection until its token next changes
  private scheduleRetry(): void {
    if (this.retryTimer) return;
    const delay = Math.min(RETRY_BASE_MS * 2 ** this.retryAttempt++, RETRY_MAX_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.socket?.connect();
    }, delay);
  }

  private cancelRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAttempt = 0;
  }

  on(event: SocketEventValue | string, handler: Handler): () => void {
    if (!this._listeners.has(event)) {
      this._listeners.set(event, new Set());
    }
    const handlers = this._listeners.get(event)!;
    if (!handlers.has(handler)) {
      handlers.add(handler);
      this.socket?.on(event, handler);
    }

    return () => {
      this.off(event, handler);
    };
  }

  off(event: SocketEventValue | string, handler: Handler): void {
    const handlers = this._listeners.get(event);
    handlers?.delete(handler);
    if (handlers && handlers.size === 0) {
      this._listeners.delete(event);
    }
    this.socket?.off(event, handler);
  }

  onAny(handler: (event: string, ...args: any[]) => void): () => void {
    if (!this._anyListeners.has(handler)) {
      this._anyListeners.add(handler);
      this.socket?.onAny(handler);
    }
    return () => this.offAny(handler);
  }

  offAny(handler: (event: string, ...args: any[]) => void): void {
    this._anyListeners.delete(handler);
    this.socket?.offAny(handler);
  }

  emit(event: string, data?: unknown): void {
    this.socket?.emit(event, data);
  }

  /**
   * Emit, and settle with the server's answer. Sent at once when connected,
   * or when the socket reconnects; rejects with no socket, or no answer
   * within timeoutMs.
   */
  emitWithAck<T = unknown>(event: string, data: unknown, timeoutMs = 10_000): Promise<T> {
    if (!this.socket) return Promise.reject(new Error("Not connected."));
    return this.socket.timeout(timeoutMs).emitWithAck(event, data);
  }

  disconnect(): void {
    this.cancelRetry();
    this.socket?.removeAllListeners();
    this.socket?.offAny();
    this.socket?.disconnect();
    this.socket = null;
    this._url = null;
    this._token = null;
    // listeners are intentionally kept — they'll be re-attached on next ensureConnected()
  }

  get isConnected(): boolean {
    return this.socket?.connected ?? false;
  }
}

export const socketManager = new SocketManager();

/** Includes iPads requesting desktop pages, while leaving touchscreen PCs alone. */
export function browserMobilePlatform(
  client: { userAgent?: string; platform?: string; maxTouchPoints?: number } | undefined = typeof navigator ===
  "undefined"
    ? undefined
    : navigator,
): IMobilePlatform | null {
  if (/android/i.test(client?.userAgent ?? "")) return "android";
  if (/iphone|ipad|ipod/i.test(client?.userAgent ?? "")) return "ios";
  if (client?.platform === "MacIntel" && (client.maxTouchPoints ?? 0) > 1) return "ios";
  return null;
}
