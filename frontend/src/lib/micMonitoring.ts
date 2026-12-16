// A settings preview temporarily owns local mic playback so a call's sidetone
// does not add a second, differently delayed copy. Each preview releases its own
// claim even when capture is stopped, replaced, or unmounted.
let previews = 0;
const listeners = new Set<() => void>();

export const getMicPreviewPlayback = () => previews > 0;
export function subscribeMicPreviewPlayback(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function acquireMicPreviewPlayback(): () => void {
  previews++;
  listeners.forEach((listener) => listener());
  let released = false;
  return () => {
    if (released) return;
    released = true;
    previews--;
    listeners.forEach((listener) => listener());
  };
}
