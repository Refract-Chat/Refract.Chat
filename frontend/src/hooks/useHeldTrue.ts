import { useEffect, useState } from "react";

/**
 * `value`, but once true it stays true until `value` has been false for
 * `holdMs`. Speaking flickers off at every gap between words; held, a
 * sentence plays an animated avatar once rather than starting and stopping it
 * dozens of times.
 */
export function useHeldTrue(value: boolean, holdMs: number): boolean {
  const [held, setHeld] = useState(value);
  useEffect(() => {
    if (value) {
      setHeld(true);
      return;
    }
    const timer = setTimeout(() => setHeld(false), holdMs);
    return () => clearTimeout(timer);
  }, [value, holdMs]);
  return value || held;
}
