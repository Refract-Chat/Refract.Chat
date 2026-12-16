/** The local audio state shared with everyone allowed to see the call. */
export interface IVoiceState {
  isMuted: boolean;
  isDeaf: boolean;
}

/**
 * Serializes status changes so a slow request cannot overwrite a newer toggle.
 * One publisher belongs to one participant session; stop it when that session ends.
 */
export class VoiceStatePublisher {
  private desired?: IVoiceState;
  private version = 0;
  private pending = false;
  private stopped = false;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private publish: (state: IVoiceState) => Promise<unknown>) {}

  update(state: IVoiceState) {
    // Microphone changes can finish after the deafen toggle. Never publish an
    // unmuted/deafened combination while that asynchronous change settles.
    const next = { ...state, isMuted: state.isMuted || state.isDeaf };
    if (this.stopped || (this.desired?.isMuted === next.isMuted && this.desired?.isDeaf === next.isDeaf)) return;
    this.desired = next;
    this.republish();
  }

  /** Restore the current status after the signalling connection recovers. */
  republish() {
    if (this.stopped) return;
    this.version++;
    clearTimeout(this.timer);
    void this.flush();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private async flush() {
    if (this.stopped || this.pending || !this.desired) return;
    this.pending = true;
    const version = this.version;
    let delay = 30_000;
    try {
      await this.publish({ ...this.desired });
    } catch {
      // The join webhook or a recovering connection may not be ready yet.
      delay = 5_000;
    } finally {
      this.pending = false;
      if (!this.stopped) {
        if (version !== this.version) void this.flush();
        // One timer either retries a failed write or refreshes an idle call.
        else this.timer = setTimeout(() => this.republish(), delay);
      }
    }
  }
}
