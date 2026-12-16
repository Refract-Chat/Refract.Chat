/** "Off", "30 seconds", "2 minutes", "1 hour" */
export function describeSlowMode(seconds: number): string {
  if (seconds <= 0) return "Off";
  if (seconds < 60) return `${seconds} seconds`;
  if (seconds < 3600) return seconds === 60 ? "1 minute" : `${Math.round(seconds / 60)} minutes`;
  return seconds === 3600 ? "1 hour" : `${Math.round(seconds / 3600)} hours`;
}

/** a countdown: "45s", "3:05", "1:02:05" */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s}s`;
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(s % 60)}` : `${minutes}:${pad(s % 60)}`;
}
