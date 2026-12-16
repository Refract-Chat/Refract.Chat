const SPARK_COLORS = ["#fff7ae", "#ffd166", "#ff9f1c", "#ff6b35", "#ef476f"];
const SMOKE_COLORS = ["#4b5563", "#6b7280", "#374151"];

/**
 * Blow up the point (x, y) on screen: a flash, a fireball, a shockwave, sparks
 * and smoke, and a shake of the whole app.
 *
 * It draws straight onto document.body and tidies up after itself, so it
 * outlives whatever asked for it - the dialog that set it off usually closes
 * while it is still going. Anyone who has asked their system not to animate
 * gets nothing.
 */
export function explode(x: number, y: number) {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, {
    position: "fixed",
    inset: "0",
    pointerEvents: "none",
    zIndex: "9999",
    overflow: "hidden",
  });
  document.body.appendChild(layer);

  const piece = (styles: Partial<CSSStyleDeclaration>) => {
    const element = document.createElement("div");
    Object.assign(element.style, { position: "absolute", left: `${x}px`, top: `${y}px`, ...styles });
    layer.appendChild(element);
    return element;
  };
  const circle = (size: number, background: string, extra: Partial<CSSStyleDeclaration> = {}) =>
    piece({
      width: `${size}px`,
      height: `${size}px`,
      marginLeft: `${-size / 2}px`,
      marginTop: `${-size / 2}px`,
      borderRadius: "50%",
      background,
      ...extra,
    });

  const animations: Animation[] = [];

  const flash = piece({
    left: "0",
    top: "0",
    width: "100%",
    height: "100%",
    background: `radial-gradient(circle at ${x}px ${y}px, rgba(255,250,220,0.95), rgba(255,160,60,0.55) 25%, rgba(0,0,0,0) 65%)`,
  });
  animations.push(
    flash.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 650, easing: "ease-out", fill: "forwards" }),
  );

  const fireball = circle(
    120,
    "radial-gradient(circle, #fffbe0 0%, #ffd166 30%, #ff6b35 60%, rgba(239,71,111,0) 72%)",
    {
      filter: "blur(2px)",
    },
  );
  animations.push(
    fireball.animate(
      [
        { transform: "scale(0.2)", opacity: 1 },
        { transform: "scale(2.6)", opacity: 0.95, offset: 0.35 },
        { transform: "scale(3.4)", opacity: 0 },
      ],
      { duration: 900, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)", fill: "forwards" },
    ),
  );

  const shockwave = circle(60, "transparent", { border: "4px solid rgba(255,230,180,0.9)" });
  animations.push(
    shockwave.animate(
      [
        { transform: "scale(0.3)", opacity: 1, borderWidth: "6px" },
        { transform: "scale(14)", opacity: 0, borderWidth: "1px" },
      ],
      { duration: 800, easing: "cubic-bezier(0.1, 0.7, 0.3, 1)", fill: "forwards" },
    ),
  );

  const boom = piece({
    fontSize: "72px",
    lineHeight: "1",
    transform: "translate(-50%, -50%)",
  });
  boom.textContent = "💥";
  animations.push(
    boom.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.2) rotate(-20deg)", opacity: 0 },
        { transform: "translate(-50%, -50%) scale(1.6) rotate(8deg)", opacity: 1, offset: 0.25 },
        { transform: "translate(-50%, -50%) scale(1.3) rotate(0deg)", opacity: 1, offset: 0.6 },
        { transform: "translate(-50%, -50%) scale(1.8)", opacity: 0 },
      ],
      { duration: 1100, easing: "ease-out", fill: "forwards" },
    ),
  );

  for (let index = 0; index < 48; index++) {
    const angle = (index / 48) * Math.PI * 2 + Math.random() * 0.4;
    const distance = 140 + Math.random() * 360;
    const size = 4 + Math.random() * 8;
    const dx = Math.cos(angle) * distance;
    // sparks fly out, then drop a little under gravity
    const dy = Math.sin(angle) * distance;
    const spark = circle(size, SPARK_COLORS[index % SPARK_COLORS.length], {
      boxShadow: `0 0 ${size * 2}px ${SPARK_COLORS[index % SPARK_COLORS.length]}`,
    });
    animations.push(
      spark.animate(
        [
          { transform: "translate(0, 0) scale(1)", opacity: 1 },
          { transform: `translate(${dx * 0.8}px, ${dy * 0.8}px) scale(0.9)`, opacity: 1, offset: 0.55 },
          { transform: `translate(${dx}px, ${dy + 120}px) scale(0.3)`, opacity: 0 },
        ],
        { duration: 800 + Math.random() * 700, easing: "cubic-bezier(0.15, 0.7, 0.4, 1)", fill: "forwards" },
      ),
    );
  }

  for (let index = 0; index < 14; index++) {
    const angle = Math.random() * Math.PI * 2;
    const distance = 40 + Math.random() * 120;
    const size = 50 + Math.random() * 70;
    const smoke = circle(size, SMOKE_COLORS[index % SMOKE_COLORS.length], { filter: "blur(10px)", opacity: "0" });
    animations.push(
      smoke.animate(
        [
          { transform: "translate(0, 0) scale(0.3)", opacity: 0 },
          { opacity: 0.55, offset: 0.25 },
          {
            transform: `translate(${Math.cos(angle) * distance}px, ${Math.sin(angle) * distance - 90}px) scale(1.6)`,
            opacity: 0,
          },
        ],
        { duration: 1400 + Math.random() * 600, delay: 150, easing: "ease-out", fill: "forwards" },
      ),
    );
  }

  document
    .getElementById("root")
    ?.animate(
      [
        { transform: "translate(0, 0)" },
        { transform: "translate(-12px, 8px)" },
        { transform: "translate(10px, -10px)" },
        { transform: "translate(-8px, -6px)" },
        { transform: "translate(6px, 8px)" },
        { transform: "translate(-3px, 2px)" },
        { transform: "translate(0, 0)" },
      ],
      { duration: 550, easing: "ease-out" },
    );

  void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => layer.remove());
}
