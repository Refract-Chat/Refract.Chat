import { useEffect, useState } from "react";
import { ImagePlay, Pause, Play } from "lucide-react";
import { gifMediaUrl, type GifReference } from "@refract-chat/sdk";

import { useInstanceConfig } from "../hooks/useInstanceConfig";
import { usePreferences } from "../contexts/PreferencesContext";
import { loadAnimationTiming, type AnimationTiming } from "../lib/animatedImage";
import { AnimatedImage } from "./AnimatedImage";

// the most a GIF is drawn at in a message
const MAX_GIF_HEIGHT = 200;
/** how many times a GIF plays through before it stops by itself */
export const GIF_PLAYS = 5;
// how long one plays when its timing cannot be read, about five times through a typical GIF
const UNTIMED_PLAY_MS = 15_000;

/**
 * A GIF sitting inline in a message.
 *
 * It plays five times through and stops on its first frame, so a conversation
 * full of them settles down. A click pauses it where it is, and another plays
 * it again for another five. The badge in its corner is the same control for
 * the keyboard.
 *
 * With autoplay turned off it starts on its first frame with a badge, and
 * plays while hovered or focused - the usual way chat clients honour that
 * setting without hiding the GIF altogether - or once clicked.
 *
 * KLIPY has no separate still image to point at, so AnimatedImage holds the
 * frame it stopped on in a canvas, and drops the animation until it is
 * wanted. Playing it again starts from the beginning, out of the browser
 * cache. How long a time through takes is read from the file itself
 * (lib/animatedImage).
 */
export function InlineGif({ gif }: { gif: GifReference }) {
  const { gifSettings } = useInstanceConfig();
  const url = gifMediaUrl(gif);
  if (!url) return <GifLabel />;
  // the page may only fetch (rather than just show) KLIPY and this instance's own gifgooder
  const readTiming = gif.provider === "klipy" || `https://${gif.host}` === gifSettings.origins?.gifgooder;
  return <PlayingGif key={url} gif={gif} url={url} readTiming={readTiming} />;
}

function PlayingGif({ gif, url, readTiming }: { gif: GifReference; url: string; readTiming: boolean }) {
  const { preferences } = usePreferences();
  const autoplay = preferences.autoplayGifs ?? true;

  // hovered or focused, which plays it when autoplay is off
  const [active, setActive] = useState(false);
  // a click's say, over autoplay and hovering
  const [chosen, setChosen] = useState<"play" | "pause" | null>(null);
  // it has played its five times since it last started
  const [finished, setFinished] = useState(false);
  const [timing, setTiming] = useState<AnimationTiming | null | undefined>(undefined);
  // when the playing image loaded, which is when its animation started
  const [startedAt, setStartedAt] = useState<number | null>(null);

  const wanted = chosen === "play" || (chosen === null && (autoplay || active));
  const playing = wanted && !finished;
  // a still picture never needs stopping
  const still = timing?.frames.length === 1;

  const height = Math.min(gif.height, MAX_GIF_HEIGHT);
  const width = Math.max(1, Math.round((gif.width * height) / gif.height));
  const sizeStyle = { width: `${width}px`, aspectRatio: `${width} / ${height}` };

  useEffect(() => {
    if (!readTiming) {
      setTiming(null);
      return;
    }
    let current = true;
    setTiming(undefined);
    void loadAnimationTiming(url).then((read) => {
      if (current) setTiming(read);
    });
    return () => {
      current = false;
    };
  }, [url, readTiming]);

  // stop once it has played its five times, on the first frame it starts each one with
  useEffect(() => {
    if (!playing || startedAt === null || timing === undefined || still) return;
    const playsFor = timing ? timing.total * GIF_PLAYS : UNTIMED_PLAY_MS;
    const left = Math.max(0, startedAt + playsFor - performance.now());
    const timer = setTimeout(() => setFinished(true), left);
    return () => clearTimeout(timer);
  }, [playing, startedAt, timing, still]);

  // the image goes when it stops playing, and a new one starts from the beginning
  useEffect(() => {
    if (!playing) setStartedAt(null);
  }, [playing]);

  const toggle = () => {
    if (playing) {
      setChosen("pause");
      return;
    }
    setChosen("play");
    setFinished(false);
  };

  return (
    <span
      className="group relative my-0.5 inline-block max-w-full cursor-pointer align-bottom"
      onClick={toggle}
      onMouseEnter={() => {
        setActive(true);
        // without autoplay a hover is how it plays, five times each time
        if (!autoplay && chosen === null) setFinished(false);
      }}
      onMouseLeave={() => setActive(false)}
      onFocus={() => {
        setActive(true);
        if (!autoplay && chosen === null) setFinished(false);
      }}
      onBlur={() => setActive(false)}>
      <AnimatedImage
        url={url}
        playing={playing}
        alt="GIF"
        pausedLabel="GIF, paused"
        width={width}
        height={height}
        loading="lazy"
        readTiming={readTiming}
        className="block h-auto max-w-full rounded-md bg-foreground/5"
        style={sizeStyle}
        onStart={setStartedAt}
      />
      <button
        type="button"
        aria-label={playing ? "Pause GIF" : "Play GIF"}
        onClick={(event) => {
          event.stopPropagation();
          toggle();
        }}
        className={`absolute left-1.5 top-1.5 inline-flex items-center gap-0.5 rounded bg-black/60 px-1 py-px text-[10px] font-bold leading-tight text-white outline-none transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring ${
          playing ? "opacity-0 group-hover:opacity-100" : ""
        }`}>
        {playing ? <Pause size={10} aria-hidden /> : <Play size={10} aria-hidden />}
        GIF
      </button>
    </span>
  );
}

/** A GIF in a one-line preview, where the image itself would not fit. */
export function GifLabel() {
  return (
    <span className="inline-flex items-center gap-1 align-middle italic text-foreground/50">
      <ImagePlay size={12} /> GIF
    </span>
  );
}
