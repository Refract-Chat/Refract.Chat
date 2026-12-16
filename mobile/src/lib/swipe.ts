// What a swipe has to do before it counts. These run on the UI thread inside
// gesture callbacks (the "worklet" directive), so they are plain functions of
// plain values.

// past this share of the width, or flicked faster than this (points per second), letting go goes back
export const BACK_SHARE = 0.3;
export const BACK_VELOCITY = 500;

/** Whether a directional swipe has travelled far enough, or was flicked, to go back. */
export function shouldGoBack(
  dx: number,
  velocityX: number,
  width: number,
  direction: "right" | "left" | "either" = "right",
) {
  "worklet";
  if (width <= 0 || dx === 0) return false;
  const sign = direction === "left" || (direction === "either" && dx < 0) ? -1 : 1;
  const distance = dx * sign;
  return distance > width * BACK_SHARE || (distance > 0 && velocityX * sign > BACK_VELOCITY);
}

/** a swipe to the left this far, letting go, replies */
export const REPLY_THRESHOLD = 56;
/** a message follows the finger this far at most */
export const REPLY_MAX_OFFSET = 72;

/**
 * Where a message sits when its swipe to the left has gone `dx` points (so `dx`
 * is negative): with the finger up to the reply distance, then pulled harder
 * and harder against so it settles short of the limit. A swipe to the right
 * moves nothing.
 */
export function replyOffset(dx: number) {
  "worklet";
  const pull = Math.max(0, -dx);
  if (pull <= REPLY_THRESHOLD) return pull === 0 ? 0 : -pull;
  const room = REPLY_MAX_OFFSET - REPLY_THRESHOLD;
  return -(REPLY_THRESHOLD + room * (1 - Math.exp(-(pull - REPLY_THRESHOLD) / room)));
}

/** how far the reply icon has come in: 0 at rest, 1 once letting go would reply */
export function replyProgress(dx: number) {
  "worklet";
  return Math.min(1, Math.max(0, -dx) / REPLY_THRESHOLD);
}

export function reachedReplyThreshold(dx: number) {
  "worklet";
  return -dx >= REPLY_THRESHOLD;
}
