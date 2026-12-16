import { useEffect, useId, useState } from "react";

// Eye bounds in normalized artwork coordinates, independent of the display size.
const eyes = {
  "hello-transparent": [
    [408, 450, 67, 67],
    [625, 533, 71, 71],
  ],
  "sheltered-chair": [
    [438, 388, 67, 67],
    [642, 463, 71, 67],
  ],
  sunny: [
    [379, 427, 68, 78],
    [613, 481, 68, 77],
  ],
  rainy: [
    [379, 421, 71, 67],
    [592, 479, 71, 71],
  ],
  stormy: [
    [379, 433, 79, 88],
    [588, 483, 83, 92],
  ],
  windy: [
    [454, 454, 83, 63],
    [704, 521, 67, 58],
  ],
  hot: [
    [371, 446, 71, 50],
    [592, 517, 75, 54],
  ],
  cold: [
    [367, 450, 71, 58],
    [592, 517, 75, 67],
  ],
  picnic: [
    [444, 427, 70, 70],
    [672, 501, 75, 70],
  ],
  kite: [
    [497, 432, 68, 68],
    [718, 504, 74, 69],
  ],
  telescope: [
    [385, 430, 77, 77],
    [638, 518, 80, 75],
  ],
  lantern: [
    [398, 417, 74, 75],
    [635, 496, 77, 73],
  ],
  "seated-boat": [
    [475, 417, 67, 67],
    [700, 488, 71, 71],
  ],
  "seated-armchair": [
    [390, 377, 67, 63],
    [598, 447, 67, 63],
  ],
} as const;

export type BeamArt = keyof typeof eyes;

/** Eyelids travel with the artwork, while their own short motion closes the eyes. */
export function BeamBlink({ art, paused = false }: { art: BeamArt; paused?: boolean }) {
  const id = useId();
  const [blinking, setBlinking] = useState(false);
  useEffect(() => {
    setBlinking(false);
    if (paused) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(
        () => {
          setBlinking(true);
          timer = setTimeout(() => {
            setBlinking(false);
            schedule();
          }, 180);
        },
        2000 + Math.random() * 5000,
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [paused, art]);
  return (
    <svg className="beam-eyelids" data-blinking={blinking} viewBox="0 0 1000 1000" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop stopColor="#0b193e" />
          <stop offset="1" stopColor="#23345a" />
        </linearGradient>
      </defs>
      <g>
        {eyes[art].map(([x, y, rx, ry], index) => (
          <g key={index} transform={`translate(${x} ${y})`}>
            <defs>
              <clipPath id={`${id}-eye-${index}`}>
                <ellipse rx={rx} ry={ry} />
              </clipPath>
            </defs>
            <g clipPath={`url(#${id}-eye-${index})`} fill={`url(#${id})`}>
              <path className="beam-upper-lid" d={`M${-rx} ${-3 * ry} H${rx} V0 Q0 ${ry * 0.45} ${-rx} 0Z`} />
              <path className="beam-lower-lid" d={`M${-rx} 0 Q0 ${ry * 0.42} ${rx} 0 V${3 * ry} H${-rx}Z`} />
            </g>
          </g>
        ))}
      </g>
    </svg>
  );
}
