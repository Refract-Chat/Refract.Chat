/**
 * What this page knows of the desktop app's local control (Stream Deck
 * Control, electron/src/main/localControl.ts): whether it is switched on, and whether a
 * program outside the app is holding push to talk or push to mute down.
 *
 * components/LocalControlBridge fills it in from the desktop app. The call's
 * microphone (components/MicProcessorBridge, lib/micPipeline) reads it, so a
 * hold from outside is one more finger on the key, and writes back which
 * holds are in effect, whoever is holding, for the bridge to report.
 *
 * In a browser, or with the setting off, nothing fills it in: it stays off and
 * nothing is held. Plain state without React or the desktop bridge, so the
 * microphone's own modules can read it wherever they run.
 */

export interface Holds {
  /** push to talk */
  talk: boolean;
  /** push to mute */
  mute: boolean;
}

export const NO_HOLDS: Holds = Object.freeze({ talk: false, mute: false });

let enabled = false;
let clientHolds: Holds = NO_HOLDS;
let activeHolds: Holds = NO_HOLDS;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

const sameHolds = (a: Holds, b: Holds) => a.talk === b.talk && a.mute === b.mute;

export const localControlLink = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  /** whether local control is switched on in this desktop app */
  isEnabled: (): boolean => enabled,
  /** what programs outside the app are holding down; the same object until it changes */
  clientHolds: (): Holds => clientHolds,
  /** the holds in effect in the call right now, by the bound key or from outside */
  activeHolds: (): Holds => activeHolds,

  setEnabled(next: boolean): void {
    if (enabled === next) return;
    enabled = next;
    // a hold belongs to the socket it came over, which is gone when this goes off
    if (!next) clientHolds = NO_HOLDS;
    tell();
  },

  setClientHolds(next: Holds): void {
    const holds = enabled ? { talk: next.talk === true, mute: next.mute === true } : NO_HOLDS;
    if (sameHolds(clientHolds, holds)) return;
    clientHolds = holds;
    tell();
  },

  /** from the call's microphone: whether push to talk, or push to mute, is held right now */
  setActiveHold(kind: keyof Holds, held: boolean): void {
    if (activeHolds[kind] === held) return;
    activeHolds = { ...activeHolds, [kind]: held };
    tell();
  },

  /** the desktop bridge went away: off, and nothing held from outside */
  reset(): void {
    if (!enabled && clientHolds === NO_HOLDS) return;
    enabled = false;
    clientHolds = NO_HOLDS;
    tell();
  },
};
