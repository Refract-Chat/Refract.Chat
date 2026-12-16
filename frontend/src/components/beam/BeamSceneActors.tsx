import { useState, type CSSProperties } from "react";
import type { BeamPose } from "./weatherScene";
import "./beamActors.css";

const activities = ["paw", "sniff", "hop", "look"] as const;
type Activity = (typeof activities)[number];
type Phase = "nap" | "wake" | "outbound" | "play" | "recover" | "inbound" | "rest" | "settle";

const nextPhase: Record<Phase, Phase> = {
  nap: "wake",
  wake: "outbound",
  outbound: "play",
  play: "recover",
  recover: "inbound",
  inbound: "rest",
  rest: "settle",
  settle: "nap",
};
const playSeconds = { paw: 3.1, sniff: 3.6, hop: 2.7, look: 3.8, balance: 3.5 };

function planOuting(previous?: { activity: Activity; remaining: Activity[] }) {
  const bag = previous?.remaining.length ? previous.remaining : activities;
  const choices = bag.length > 1 ? bag.filter((item) => item !== previous?.activity) : bag;
  const activity = choices[Math.floor(Math.random() * choices.length)];
  return { activity, remaining: bag.filter((item) => item !== activity), napSeconds: 12 + Math.random() * 12 };
}

/** One animation clock per phase, so backgrounding also pauses the decisions. */
export function BeamSceneActors({ pose, still }: { pose: BeamPose; still: boolean }) {
  const [outing, setOuting] = useState(() => planOuting());
  const [right, setRight] = useState(false);
  const [phase, setPhase] = useState<Phase>("nap");
  const boat = pose === "boat";
  const pet = ["chair", "sleep", "lantern", "telescope"].includes(pose) ? "biscuit" : "pepper";
  // The boat artwork is 96px wide. Both berths share the well to Beam's left.
  const leftBed = boat ? 10 : 39;
  const rightBed = boat ? 22 : 94;
  const start = right ? rightBed : leftBed;
  const finish = right ? leftBed : rightBed;
  const stop = boat ? 16 : right ? 7 : 124;
  const activity = boat && outing.activity === "hop" ? "balance" : outing.activity;
  const returning = phase === "inbound" || phase === "rest" || phase === "settle";
  const facesLeft = !boat && (returning ? !right : right);
  const from = returning ? stop : start;
  const to = returning ? finish : phase === "wake" || phase === "nap" ? start : stop;
  const strides = boat ? 1 : Math.max(1, Math.round(Math.abs(to - from) / 18));
  const walkSeconds = strides * (boat ? 0.95 : 0.63);
  const seconds: Record<Phase, number> = {
    nap: outing.napSeconds,
    wake: 2.4,
    outbound: walkSeconds,
    play: playSeconds[activity],
    recover: 1.9,
    inbound: walkSeconds,
    rest: 1.7,
    settle: 2.7,
  };
  // CSS custom-property URLs resolve against the consuming stylesheet. Make the
  // sprite absolute so Electron's ./ base cannot turn beam/ into assets/beam/.
  const petImage = new URL(`${import.meta.env.BASE_URL}beam/beam-${pet}-poses.webp`, document.baseURI).href;
  const style = {
    "--pet-from": `${from}px`,
    "--pet-to": `${to}px`,
    "--pet-seconds": `${seconds[phase]}s`,
    "--pet-strides": strides,
    "--pet-image": `url("${petImage}")`,
  } as CSSProperties;
  return (
    <span
      className="beam-actors"
      aria-hidden="true"
      data-deck={boat}
      data-phase={phase}
      data-action={activity}
      data-bed={right ? "right" : "left"}
      style={style}>
      <span
        key={phase}
        className="beam-pet-track"
        onAnimationEnd={(event) => {
          if (still || event.target !== event.currentTarget) return;
          if (phase === "settle") {
            setRight(!right);
            setOuting(planOuting(outing));
          }
          setPhase(nextPhase[phase]);
        }}>
        <span className="beam-pet-facing" style={{ transform: facesLeft ? "scaleX(-1)" : undefined }}>
          <span className="beam-pet-gait">
            <span className="beam-pet" />
            <span className="beam-pet-curled" />
            {phase === "play" && activity === "paw" && <span className="beam-pet-paw" />}
            {phase === "recover" && !boat && <span className="beam-pet-turn" />}
          </span>
        </span>
      </span>
    </span>
  );
}

export function BeamKite() {
  return (
    <span className="beam-kite-rig">
      <svg viewBox="0 0 164 132" className="beam-kite-line" focusable="false">
        <path d="M 20 29 Q 28 63 83 80" />
      </svg>
      <img
        className="beam-flying-kite"
        src={`${import.meta.env.BASE_URL}beam/beam-kite-prop.webp`}
        alt=""
        draggable={false}
      />
    </span>
  );
}
