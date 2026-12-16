export interface OrbitLightTarget {
  element: HTMLElement;
  /** The portrait's centre and scaled size, in canvas CSS pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Ray {
  angle: number;
  distance: number;
  speed: number;
  length: number;
  edge: number;
  age: number;
  colour: string;
  sparkle: boolean;
  /** Distance from the orb to the portrait's far edge, where its spectrum emerges. */
  refraction?: number;
}

const COLOURS = ["154, 225, 255", "196, 177, 255", "244, 185, 226", "180, 244, 238"];
const SPECTRUM = [
  "255, 85, 103",
  "255, 164, 77",
  "255, 230, 111",
  "112, 242, 172",
  "88, 214, 255",
  "123, 149, 255",
  "199, 116, 255",
];
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const GLINT_DURATION = 0.85;
const RAY_INTERVAL = 0.5;

function removeGlint(element: HTMLElement) {
  element.removeAttribute("data-orbit-lit");
  element.style.removeProperty("--orbit-glint");
  element.style.removeProperty("--orbit-glint-progress");
}

/** A swept tip avoids skipping a portrait; the far intersection locates the prism's exit. */
function portraitExit(
  originX: number,
  originY: number,
  dx: number,
  dy: number,
  previous: number,
  next: number,
  target: OrbitLightTarget,
) {
  if (target.width <= 0 || target.height <= 0) return null;
  // An ellipse stays inside the rounded portrait instead of lighting empty corners.
  const x = (originX - target.x) / (target.width / 2);
  const y = (originY - target.y) / (target.height / 2);
  const vx = dx / (target.width / 2);
  const vy = dy / (target.height / 2);
  const a = vx * vx + vy * vy;
  const b = 2 * (x * vx + y * vy);
  const discriminant = b * b - 4 * a * (x * x + y * y - 1);
  if (discriminant < 0 || a === 0) return null;
  const entry = (-b - Math.sqrt(discriminant)) / (2 * a);
  const exit = (-b + Math.sqrt(discriminant)) / (2 * a);
  return entry <= next && exit >= previous ? exit : null;
}

/** Owned by the orbit's existing animation loop; this creates no timers or observers. */
export function createOrbitLight(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  const glints = new Map<HTMLElement, number>();
  let rays: Ray[] = [];
  let width = 0;
  let height = 0;
  let orbRadius = 0;
  let pixelRatio = 0;
  let nextRay = RAY_INTERVAL;
  let direction = Math.random() * Math.PI * 2;

  const clear = () => {
    rays = [];
    glints.forEach((_, element) => removeGlint(element));
    glints.clear();
    context?.clearRect(0, 0, width, height);
  };

  const resize = (nextWidth: number, nextHeight: number, nextRadius: number) => {
    nextWidth = Math.max(0, Number.isFinite(nextWidth) ? nextWidth : 0);
    nextHeight = Math.max(0, Number.isFinite(nextHeight) ? nextHeight : 0);
    nextRadius = Math.max(0, Number.isFinite(nextRadius) ? nextRadius : 0);
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (width === nextWidth && height === nextHeight && orbRadius === nextRadius && pixelRatio === ratio) return;
    clear();
    width = nextWidth;
    height = nextHeight;
    orbRadius = nextRadius;
    pixelRatio = ratio;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context?.setTransform(ratio, 0, 0, ratio, 0, 0);
  };

  const emit = () => {
    direction = (direction + GOLDEN_ANGLE) % (Math.PI * 2);
    const angle = direction + (Math.random() - 0.5) * 0.32;
    const edge = Math.min(width / 2 / Math.abs(Math.cos(angle)), height / 2 / Math.abs(Math.sin(angle)));
    rays.push({
      angle,
      distance: orbRadius * 0.9,
      speed: Math.min(350, Math.max(180, Math.max(width, height) * 0.34)) * (0.85 + Math.random() * 0.3),
      length: Math.min(135, Math.max(65, width * 0.12)) * (0.8 + Math.random() * 0.4),
      edge,
      age: 0,
      colour: COLOURS[Math.floor(Math.random() * COLOURS.length)],
      sparkle: Math.random() < 0.35,
    });
  };

  const draw = (ray: Ray) => {
    if (!context) return;
    const start = Math.max(orbRadius * 0.85, ray.distance - ray.length);
    const end = Math.min(ray.distance, ray.refraction ?? Infinity);
    const fadeIn = Math.min(1, (end - orbRadius * 0.9) / 24);
    const fadeOut = Math.max(0, Math.min(1, (ray.edge + ray.length * 0.25 - ray.distance) / (ray.length * 0.8)));
    const shimmer = 0.87 + Math.sin(ray.age * 15 + ray.angle) * 0.13;
    context.save();
    context.translate(width / 2, height / 2);
    context.rotate(ray.angle);
    context.globalAlpha = fadeIn * fadeOut * shimmer;

    if (start < end) {
      // The incoming beam stays pale; its colours separate only after the portrait.
      const halo = context.createLinearGradient(start, 0, end, 0);
      halo.addColorStop(0, `rgba(${ray.colour}, 0)`);
      halo.addColorStop(0.7, `rgba(${ray.colour}, 0.1)`);
      halo.addColorStop(1, `rgba(${ray.colour}, 0.24)`);
      context.fillStyle = halo;
      context.beginPath();
      context.moveTo(start, 0);
      context.lineTo(end - 4, -3.5);
      context.lineTo(end + 1.5, 0);
      context.lineTo(end - 4, 3.5);
      context.closePath();
      context.fill();

      const core = context.createLinearGradient(start, 0, end, 0);
      core.addColorStop(0, `rgba(${ray.colour}, 0)`);
      core.addColorStop(0.55, `rgba(${ray.colour}, 0.3)`);
      core.addColorStop(1, "rgba(239, 250, 255, 0.86)");
      context.strokeStyle = core;
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(start, 0);
      context.lineTo(end, 0);
      context.stroke();
    }

    if (ray.refraction != null && ray.distance > ray.refraction) {
      const travel = ray.distance - ray.refraction;
      const tail = Math.max(0, travel - ray.length);
      context.translate(ray.refraction, 0);
      // A spectrum fan grows from the far side of the portrait, not from the orb.
      SPECTRUM.forEach((colour, index) => {
        const spread = (index - (SPECTRUM.length - 1) / 2) * 0.085;
        context.save();
        context.rotate(spread);
        const band = context.createLinearGradient(tail, 0, travel, 0);
        band.addColorStop(0, `rgba(${colour}, 0)`);
        band.addColorStop(0.3, `rgba(${colour}, 0.22)`);
        band.addColorStop(1, `rgba(${colour}, 0.8)`);
        context.strokeStyle = band;
        context.lineWidth = 1.4;
        context.shadowBlur = 7;
        context.shadowColor = `rgb(${colour})`;
        context.beginPath();
        context.moveTo(tail, 0);
        context.lineTo(travel, 0);
        context.stroke();
        context.restore();
      });
    } else if (ray.sparkle) {
      const gleam = Math.max(0, Math.sin(ray.age * 9 + ray.angle)) ** 8;
      context.globalAlpha *= gleam * 0.7;
      context.fillStyle = "rgb(232, 248, 255)";
      context.beginPath();
      context.moveTo(end - 3.5, 0);
      context.lineTo(end - 0.7, -0.7);
      context.lineTo(end, -4);
      context.lineTo(end + 0.7, -0.7);
      context.lineTo(end + 3.5, 0);
      context.lineTo(end + 0.7, 0.7);
      context.lineTo(end, 4);
      context.lineTo(end - 0.7, 0.7);
      context.closePath();
      context.fill();
    }
    context.restore();
  };

  const paint = (elapsed: number, talking: boolean, targets: OrbitLightTarget[]) => {
    if (!context || width <= 0 || height <= 0) return false;
    const delta = Math.max(0, Math.min(Number.isFinite(elapsed) ? elapsed : 0, 0.05));
    context.clearRect(0, 0, width, height);

    nextRay = Math.max(0, nextRay - delta);
    if (talking) {
      if (nextRay <= 0) {
        emit();
        nextRay = RAY_INTERVAL;
      }
    }

    context.globalCompositeOperation = "lighter";
    rays = rays.filter((ray) => {
      const previous = ray.distance;
      ray.distance += ray.speed * delta;
      ray.age += delta;
      if (ray.distance > ray.edge + ray.length * 0.25) return false;
      const dx = Math.cos(ray.angle);
      const dy = Math.sin(ray.angle);
      if (ray.refraction == null) {
        let nearest: { target: OrbitLightTarget; exit: number } | undefined;
        for (const target of targets) {
          const exit = portraitExit(width / 2, height / 2, dx, dy, previous, ray.distance, target);
          if (exit != null && (!nearest || exit < nearest.exit)) nearest = { target, exit };
        }
        if (nearest) {
          ray.refraction = nearest.exit;
          glints.set(nearest.target.element, 0);
        }
      }
      draw(ray);
      return true;
    });
    context.globalCompositeOperation = "source-over";

    const present = new Set(targets.map((target) => target.element));
    glints.forEach((age, element) => {
      const nextAge = age + delta;
      if (!present.has(element) || nextAge >= GLINT_DURATION) {
        removeGlint(element);
        glints.delete(element);
        return;
      }
      glints.set(element, nextAge);
      const progress = nextAge / GLINT_DURATION;
      const strength = Math.min(1, nextAge / 0.055) * (1 - progress) ** 1.7;
      if (!element.hasAttribute("data-orbit-lit")) element.setAttribute("data-orbit-lit", "true");
      element.style.setProperty("--orbit-glint", strength.toFixed(3));
      element.style.setProperty("--orbit-glint-progress", progress.toFixed(3));
    });
    return rays.length > 0 || glints.size > 0;
  };

  return { resize, paint, clear };
}
