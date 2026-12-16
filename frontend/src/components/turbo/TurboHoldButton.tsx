import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

import "./turbo-effects.css";

interface TurboHoldButtonProps {
  onConfirm: () => void;
  validate: () => boolean;
  disabled?: boolean;
  children?: ReactNode;
}

const HOLD_MS = 2000;
const IMAGINARY_BALANCE = 1_000_000_000_000;
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });

/** A continuous pointer or keyboard hold; releasing early returns every pretend dollar. */
export function TurboHoldButton({ onConfirm, validate, disabled = false, children }: TurboHoldButtonProps) {
  const button = useRef<HTMLButtonElement>(null);
  const frame = useRef<number | null>(null);
  const startedAt = useRef<number | null>(null);
  const input = useRef<"pointer" | "keyboard" | null>(null);
  const heldKey = useRef<string | null>(null);
  const halfwayAnnounced = useRef(false);
  const latest = useRef({ onConfirm, validate, disabled });
  latest.current = { onConfirm, validate, disabled };
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const id = useId();

  const reset = useCallback(() => {
    const cancelled = startedAt.current !== null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    startedAt.current = null;
    input.current = null;
    heldKey.current = null;
    setHolding(false);
    setProgress(0);
    if (cancelled) setAnnouncement("Hold cancelled. Your imaginary balance has been restored.");
  }, []);

  useEffect(() => {
    const onHidden = () => {
      if (document.hidden) reset();
    };
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", onHidden);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      startedAt.current = null;
      input.current = null;
    };
  }, [reset]);

  useEffect(() => {
    if (disabled) reset();
  }, [disabled, reset]);

  const tick = (now: number) => {
    if (startedAt.current === null || latest.current.disabled) {
      reset();
      return;
    }
    const next = Math.min(1, (now - startedAt.current) / HOLD_MS);
    setProgress(next);
    if (next >= 0.5 && !halfwayAnnounced.current) {
      halfwayAnnounced.current = true;
      setAnnouncement("Halfway. Keep holding to drain the remaining imaginary funds.");
    }
    if (next < 1) {
      frame.current = requestAnimationFrame(tick);
      return;
    }
    frame.current = null;
    startedAt.current = null;
    // Keep the input latched until release so one press can only confirm once.
    setHolding(false);
    setAnnouncement("Imaginary funds drained. Processing your application.");
    latest.current.onConfirm();
  };

  const start = (source: "pointer" | "keyboard", key: string | null = null) => {
    if (latest.current.disabled || input.current !== null || !latest.current.validate()) return false;
    input.current = source;
    heldKey.current = key;
    halfwayAnnounced.current = false;
    startedAt.current = performance.now();
    setProgress(0);
    setHolding(true);
    setAnnouncement("Draining imaginary funds. Keep holding for two seconds. Release to cancel.");
    frame.current = requestAnimationFrame(tick);
    return true;
  };

  const percentage = Math.round(progress * 100);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="turbo-button turbo-hold-button"
        aria-label="Hold to drain funds"
        aria-describedby={`${id}-help`}
        title="Press and hold for 2 seconds"
        disabled={disabled}
        data-holding={holding}
        data-charged={holding && progress >= 0.5}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          // Native pointer focus would otherwise steal focus back from an invalid field.
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          if (start("pointer")) event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerUp={() => {
          if (input.current === "pointer") reset();
        }}
        onPointerCancel={reset}
        onLostPointerCapture={reset}
        onKeyDown={(event) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          if (!event.repeat) start("keyboard", event.key);
        }}
        onKeyUp={(event) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          if (input.current === "keyboard" && heldKey.current === event.key) reset();
        }}
        onBlur={reset}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          if (event.detail === 0 && input.current === null) {
            setAnnouncement("Press and hold Space or Enter for two seconds.");
          }
        }}>
        <span className="turbo-hold-track" aria-hidden="true">
          <span style={{ transform: `scaleX(${1 - progress})` }} />
        </span>
        <span className="turbo-hold-labels" aria-hidden="true">
          <span className="turbo-hold-primary">
            {holding ? `Draining funds… ${percentage}%` : (children ?? "Hold for Greatness")}
          </span>
          <span className="turbo-hold-balance">{money.format(Math.round(IMAGINARY_BALANCE * (1 - progress)))}</span>
        </span>
      </button>
      <span id={`${id}-help`} className="sr-only">
        Hold this button, Space, or Enter continuously for two seconds. Releasing early cancels.0000147
      </span>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
    </>
  );
}
