export interface RtcSession<T, Track extends { stop(): void }> {
  value: T;
  prepare(signal: AbortSignal): Promise<void>;
  connect(): Promise<void>;
  authorize(signal: AbortSignal): Promise<void>;
  captureMicrophone(): Promise<Track | null>;
  /**
   * The microphone could not be opened (none plugged in, access refused, in
   * use elsewhere). The call goes on without one, connected and muted.
   */
  microphoneUnavailable?(error: unknown): void;
  publishMicrophone(track: Track): Promise<unknown>;
  disconnect(): Promise<void>;
  dispose(): void | Promise<void>;
}

/** One owner for connection, publication and teardown; obsolete work never publishes. */
export class RtcSessionController<T, Track extends { stop(): void }> {
  private generation = 0;
  private active: RtcSession<T, Track> | null = null;
  private abort: AbortController | null = null;
  private teardown: Promise<void> = Promise.resolve();
  constructor(
    private onSession: (session: T | null) => void,
    private onError: (error: unknown) => void,
    private onCleanupError: (error: unknown) => void = (error) => console.warn("RTC cleanup failed", error),
  ) {}

  stop() {
    this.generation++;
    this.abort?.abort();
    this.abort = null;
    this.onSession(null);
    const old = this.active;
    this.active = null;
    if (old) {
      this.teardown = this.teardown
        .then(async () => {
          try {
            await old.disconnect();
          } finally {
            await old.dispose();
          }
        })
        // Teardown belongs to the old call. Reporting it as a connection
        // failure can clear the token/channel of the replacement call.
        .catch((error) => this.onCleanupError(error));
    }
  }

  async start(create: () => RtcSession<T, Track>) {
    this.stop();
    const generation = this.generation;
    const current = () => generation === this.generation;
    let microphone: Track | null = null;
    try {
      await this.teardown;
      if (!current()) return;
      const session = create();
      this.active = session;
      this.abort = new AbortController();
      await session.prepare(this.abort.signal);
      if (!current()) return;
      this.onSession(session.value);
      await session.connect();
      if (!current()) return;
      await session.authorize(this.abort.signal);
      if (!current()) return;
      microphone = await this.openMicrophone(session, current);
      if (!current()) {
        microphone?.stop();
        return;
      }
      if (microphone) await session.publishMicrophone(microphone);
      if (!current()) microphone?.stop();
    } catch (error) {
      microphone?.stop();
      if (current()) {
        this.stop();
        this.onError(error);
      }
      // A disconnect cancels connect/publish promises. It is not a new failure.
    }
  }

  /**
   * The microphone the call starts with. Listening needs none, so one that
   * will not open is not a failed call: the session stays up, with nothing
   * published, and is told why.
   */
  private async openMicrophone(session: RtcSession<T, Track>, current: () => boolean): Promise<Track | null> {
    try {
      return await session.captureMicrophone();
    } catch (error) {
      if (current()) session.microphoneUnavailable?.(error);
      return null;
    }
  }
}
