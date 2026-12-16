import { useCallback, useLayoutEffect, useRef, useState, type SyntheticEvent } from "react";
import { loadMediaVolume, saveMediaVolume } from "../lib/mediaPlayback";

/** What a player's controls read and drive. */
export interface MediaPlayback {
  playing: boolean;
  currentTime: number;
  /** seconds; NaN until known, Infinity while a recorded WebM is still being read */
  duration: number;
  /** 0-1 */
  volume: number;
  muted: boolean;
  togglePlay: () => void;
  seek: (seconds: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
}

type MediaEvent = SyntheticEvent<HTMLMediaElement>;

/**
 * State and controls for one <audio> or <video> element, which shows no
 * controls of its own. Each player keeps its own volume, so two can play side
 * by side, but starts at the level last set on any player on this device.
 */
export function useMediaPlayback<T extends HTMLMediaElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(Number.NaN);
  const [volume, setVolumeState] = useState(loadMediaVolume);
  const [muted, setMuted] = useState(false);
  // until this player's volume is set by hand, it follows the level last set on any player
  const adjusted = useRef(false);

  useLayoutEffect(() => {
    if (!element) return;
    element.volume = volume;
    element.muted = muted;
  }, [element, volume, muted]);

  const togglePlay = useCallback(() => {
    if (!element) return;
    // a refused play (no gesture yet, or the source failed) is reported by the element's own events
    if (element.paused || element.ended) element.play().catch(() => {});
    else element.pause();
  }, [element]);

  const seek = useCallback(
    (seconds: number) => {
      if (!element || !Number.isFinite(element.duration)) return;
      element.currentTime = seconds;
      setCurrentTime(seconds);
    },
    [element],
  );

  const setVolume = useCallback((next: number) => {
    const level = Math.min(Math.max(next, 0), 1);
    adjusted.current = true;
    setVolumeState(level);
    setMuted(level === 0);
    saveMediaVolume(level);
  }, []);

  const toggleMute = useCallback(() => {
    adjusted.current = true;
    if (muted || volume === 0) {
      setMuted(false);
      // unmuting a player turned all the way down brings it back to half
      if (volume === 0) setVolumeState(0.5);
    } else {
      setMuted(true);
    }
  }, [muted, volume]);

  const mediaProps = {
    onPlay: (event: MediaEvent) => {
      if (!adjusted.current) {
        // another player may have set a new level since this one appeared
        const level = loadMediaVolume();
        event.currentTarget.volume = level;
        setVolumeState(level);
      }
      setPlaying(true);
    },
    onPause: () => setPlaying(false),
    onEnded: () => setPlaying(false),
    onTimeUpdate: (event: MediaEvent) => setCurrentTime(event.currentTarget.currentTime),
    onLoadedMetadata: (event: MediaEvent) => setDuration(event.currentTarget.duration),
    onDurationChange: (event: MediaEvent) => setDuration(event.currentTarget.duration),
    // the source was replaced or removed
    onEmptied: () => {
      setPlaying(false);
      setCurrentTime(0);
      setDuration(Number.NaN);
    },
  };

  const playback: MediaPlayback = {
    playing,
    currentTime,
    duration,
    volume,
    muted,
    togglePlay,
    seek,
    setVolume,
    toggleMute,
  };
  return { ref: setElement, element, mediaProps, playback };
}
