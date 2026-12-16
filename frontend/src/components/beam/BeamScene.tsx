import { Snowflake, Leaf, X } from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";
import { beamWeatherMood, type BeamMood, type BeamWeather } from "@refract-chat/sdk";
import "./beam.css";
import { weatherScene, type BeamPose } from "./weatherScene";
import { BeamKite, BeamSceneActors } from "./BeamSceneActors";
import { BeamBlink, type BeamArt } from "./BeamBlink";
import { useMotion } from "../../contexts/ThemeContext";

const labels: Record<BeamMood, string> = {
  greeting: "Hello!",
  idle: "Just floating by",
  sunny: "Soaking up the sunshine",
  rainy: "A little rainy out there",
  stormy: "Waiting out the storm",
  windy: "Holding on in the wind",
  hot: "Phew, it's hot!",
  cold: "Brr, keeping warm!",
};

const poseArt = {
  boat: "seated-boat",
  chair: "seated-armchair",
  sleep: "seated-armchair",
  shelter: "sheltered-chair",
  picnic: "picnic",
  kite: "kite",
  telescope: "telescope",
  lantern: "lantern",
} as const satisfies Record<BeamPose, BeamArt>;
const sceneLabels: Record<BeamPose, string> = {
  boat: "Drifting with Pepper in the boat",
  chair: "Resting indoors with Biscuit",
  sleep: "Dozing with Biscuit",
  shelter: "Keeping Pepper company indoors",
  picnic: "Sharing a picnic with Pepper the kitten",
  kite: "Flying a kite with Pepper",
  telescope: "Stargazing with Biscuit the corgi",
  lantern: "Reading Biscuit a bedtime story",
};

/** Distinct expression artwork with separate animated weather effects. */
export function BeamScene({
  state: previewMood,
  still = false,
  weatherLabel,
  onDismiss,
  weather,
  compact = false,
  pose,
  movable = false,
}: {
  weather?: BeamWeather | null;
  compact?: boolean;
  pose?: BeamPose;
  state?: BeamMood;
  still?: boolean;
  weatherLabel?: string;
  onDismiss?: () => void;
  movable?: boolean;
}) {
  // animation off, Reduce effects or the system's reduced motion keep it calm; a hidden page pauses it
  const state = weather ? beamWeatherMood(weather) : (previewMood ?? "greeting");
  const motion = useMotion();
  const [poked, setPoked] = useState(false);
  const nextPoke = useRef(0);
  const hidden = motion.hidden;
  const calm = still || motion.still;
  const { sky, night, wet, drops, wind, hot, cold, snow, ice, fog, pose: activity } = weatherScene(weather, state);
  const cloudy = sky === "overcast" || sky === "partly-cloudy";
  const resting = compact ? (pose ?? activity) : undefined;
  const art: BeamArt = resting
    ? poseArt[resting]
    : state === "greeting" || state === "idle"
      ? "hello-transparent"
      : state;
  const sprite = `${import.meta.env.BASE_URL}beam/beam-${art}.webp`;
  const title = ["Beam", weatherLabel, resting && sceneLabels[resting], labels[state]].filter(Boolean).join(" · ");
  return (
    <div
      className="beam-scene"
      data-state={state}
      data-sky={sky}
      data-night={night}
      data-wind={wind}
      data-compact={compact}
      data-pose={resting}
      data-still={calm}
      data-paused={hidden}
      data-testid="beam-scene">
      <div className="beam-effects" aria-hidden="true">
        {sky && <div className="beam-sky-glow" />}
        {night && (sky === "partly-cloudy" || sky === "night") && <i className="beam-moon" />}
        {sky === "night" && (
          <div className="beam-stars">
            <i />
            <i />
            <i />
            <i />
          </div>
        )}
        {cloudy && (
          <>
            {!night && sky === "partly-cloudy" && <i className="beam-sun" />}
            <div className="beam-cloud-bank">
              <i />
              <i />
              <i />
            </div>
          </>
        )}
        {fog && (
          <div className="beam-mist">
            <i />
            <i />
            <i />
          </div>
        )}
        {ice && (
          <div className="beam-ice-crystals">
            <Snowflake size={19} />
            <Snowflake size={13} />
          </div>
        )}
        {sky === "hail" && (
          <div className="beam-hail">
            {[0, 1, 2, 3, 4].map((i) => (
              <i key={i} style={{ "--i": i } as CSSProperties} />
            ))}
          </div>
        )}
        {(sky === "clear" || (!sky && (state === "sunny" || state === "hot"))) && (
          <>
            <i className="beam-sun" />
            <div className="beam-warmth" />
          </>
        )}
        {state === "sunny" && (!sky || sky === "clear") && (
          <>
            <div className="beam-rainbow" />
            <div className="beam-sparkles">
              <i />
              <i />
              <i />
            </div>
          </>
        )}
        {wet && (
          <>
            <i className="beam-cloud" />
            {state === "stormy" && <div className="beam-lightning" />}
            {!calm && (
              <div className="beam-rain">
                {Array.from({ length: drops }, (_, i) => (
                  <i key={i} style={{ "--i": i, left: `${((i + 0.5) * 100) / drops}%` } as CSSProperties} />
                ))}
              </div>
            )}
            {!ice && <div className="beam-puddle" />}
          </>
        )}
        {wind && (
          <div className="beam-gusts">
            <svg className="beam-air" viewBox="0 0 200 184" fill="none" aria-hidden="true">
              <path d="M-28 59 C18 77 36 30 78 44 S149 80 227 30" />
              <path d="M-34 70 C24 88 43 41 84 54 S155 85 225 45" />
              <path d="M-24 142 C36 109 57 158 111 129 S176 90 233 109" />
            </svg>
            {!wet && !snow && !ice && (
              <>
                <Leaf size={14} />
                <Leaf size={11} />
              </>
            )}
          </div>
        )}
        {hot && (
          <div className="beam-heat">
            <i />
            <i />
            <i />
          </div>
        )}
        {(cold || snow || ice) && (
          <>
            <div className="beam-frost" />
            {snow && (
              <div className="beam-snow">
                {[0, 1, 2, 3].map((i) => (
                  <Snowflake key={i} size={12} style={{ "--i": i } as CSSProperties} />
                ))}
              </div>
            )}
            <div className="beam-breath" />
          </>
        )}
      </div>
      {(state === "idle" || state === "greeting" || state === "sunny") &&
        (resting === "sleep" || (resting === "chair" && night)) && (
          <div className="beam-rest-props" aria-hidden="true">
            <div className="beam-snores">
              <i>z</i>
              <i>z</i>
              <i>Z</i>
            </div>
          </div>
        )}
      <button
        type="button"
        className="beam-character"
        aria-label="Say hello to Beam"
        title={movable ? `${title} · Drag to move · Arrow keys to move · Home to reset` : title}
        aria-description={
          movable ? title + ". Drag or use arrow keys to move Beam. Press Home to reset his position." : title
        }
        data-poked={poked && !calm}
        onClick={() => {
          if (!poked && !calm && Date.now() >= nextPoke.current) {
            nextPoke.current = Date.now() + 3000;
            setPoked(true);
          }
        }}
        onAnimationEnd={(event) => {
          if (event.animationName === "beam-poke") setPoked(false);
        }}>
        <span key={art} className="beam-body" data-art={art}>
          <img className="beam-art" src={sprite} alt="" draggable={false} />
          {art === "windy" && <img className="beam-ribbon" src={sprite} alt="" draggable={false} />}
          <span className="beam-scene-light" aria-hidden="true">
            <i />
            <i />
          </span>
          <BeamBlink key={`blink-${art}`} art={art} paused={calm || hidden} />
          {resting === "kite" && <BeamKite />}
          {resting === "boat" && <BeamSceneActors key={`pet-${resting}-${calm}`} pose={resting} still={calm} />}
        </span>
        {resting && resting !== "boat" && (
          <BeamSceneActors key={`pet-${resting}-${calm}`} pose={resting} still={calm} />
        )}
      </button>
      {onDismiss && (
        <button
          type="button"
          className="beam-dismiss"
          onClick={onDismiss}
          aria-label="Dismiss Beam for 30 minutes"
          title="See you later, Beam">
          <X size={14} />
        </button>
      )}
    </div>
  );
}
