/** A deliberate sideways or upward swipe dismisses; small taps and downward drags do not. */
export function shouldDismissToast({ dx, dy, vx, vy }: { dx: number; dy: number; vx: number; vy: number }): boolean {
  return Math.abs(dx) >= 64 || dy <= -40 || (Math.abs(dx) > 16 && Math.abs(vx) > 0.6) || (dy < -12 && vy < -0.6);
}
