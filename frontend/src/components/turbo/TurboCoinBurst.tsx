import type { CSSProperties } from "react";

import "./turbo-effects.css";

/** Decorative, bounded coin confetti; only mounted while an application is processing. */
export function TurboCoinBurst({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <div className="turbo-coin-burst" data-turbo-coin-burst aria-hidden="true">
      {Array.from({ length: 28 }, (_, index) => {
        const angle = ((index * 137.508) % 360) * (Math.PI / 180);
        const spread = 100 + (index % 6) * 35;
        const x = Math.cos(angle) * spread;
        const height = 110 + (index % 7) * 23;
        const style = {
          "--coin-x": `${x}px`,
          "--coin-y": `${-height}px`,
          "--coin-land-x": `${x * 1.4}px`,
          "--coin-land-y": `${190 + (index % 5) * 28}px`,
          "--coin-turn": `${(index % 2 ? 1 : -1) * (170 + index * 19)}deg`,
          "--coin-end-turn": `${(index % 2 ? 1 : -1) * (430 + index * 29)}deg`,
          "--coin-delay": `${(index % 5) * 22}ms`,
          "--coin-duration": `${1350 + (index % 4) * 80}ms`,
          "--coin-size": `${19 + (index % 4) * 3}px`,
        } as CSSProperties;
        return (
          <span key={index} className="turbo-burst-coin" style={style}>
            $
          </span>
        );
      })}
    </div>
  );
}
