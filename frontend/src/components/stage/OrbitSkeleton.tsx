import type { CSSProperties } from "react";

import { RefractLoader, Skeleton } from "../LoadingStates";

export function OrbitOrb() {
  return (
    <div className="modern-orbit-orb">
      <span className="modern-orbit-energy" aria-hidden="true" />
      <img
        className="modern-orbit-logo"
        src={`${import.meta.env.BASE_URL}brand/standard/icon-256.png`}
        alt="Refract"
        width={66}
        height={66}
        draggable={false}
      />
    </div>
  );
}

/** diagonals of the orbit, so a short stage's seats clear the orb and its label */
const SKELETON_SEATS = [
  [0.71, 0.71],
  [-0.71, 0.71],
  [-0.71, -0.71],
  [0.71, -0.71],
];

/** The orbit before the call connects: the same orb in the same place, with empty seats. */
export function OrbitSkeleton() {
  return (
    <div className="modern-voice-orbit call-connecting">
      <div className="modern-orbit-path" aria-hidden="true" />
      <div className="refract-skeleton-group call-connecting-seats" aria-hidden="true">
        {SKELETON_SEATS.map(([cos, sin]) => (
          <div
            key={`${cos},${sin}`}
            className="modern-orbit-person call-connecting-seat"
            style={{ "--cos": cos, "--sin": sin } as CSSProperties}>
            <Skeleton className="call-connecting-portrait" />
            <Skeleton className="call-connecting-name" />
          </div>
        ))}
      </div>
      <div className="modern-orbit-centre">
        <OrbitOrb />
        <span className="modern-orbit-channel flex items-center gap-2" role="status">
          <RefractLoader size={16} className="text-primary" />
          Connecting…
        </span>
      </div>
    </div>
  );
}
