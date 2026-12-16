/** Own a manually captured track until publication succeeds in the same room. */
export class RtcTrackCapture<Track extends { stop(): void }> {
  private generation = 0;
  private pending = false;
  private captured: Track | null = null;

  cancel() {
    this.generation++;
    this.captured?.stop();
    this.captured = null;
  }

  async publish(
    capture: () => Promise<Track>,
    publish: (track: Track) => Promise<unknown>,
    isCurrent: () => boolean,
    unpublish: (track: Track) => Promise<unknown>,
  ): Promise<Track | null> {
    if (this.pending) return null;
    this.pending = true;
    const generation = this.generation;
    const current = () => generation === this.generation && isCurrent();
    let track: Track | null = null;
    try {
      track = await capture();
      if (!current()) {
        track.stop();
        return null;
      }
      this.captured = track;
      await publish(track);
      if (!current()) {
        track.stop();
        await unpublish(track).catch(() => {});
        return null;
      }
      return track;
    } catch (error) {
      track?.stop();
      throw error;
    } finally {
      this.captured = null;
      this.pending = false;
    }
  }
}
