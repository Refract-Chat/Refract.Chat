/** Downward travel in points and release velocity in points/ms. */
export function shouldDismissSheet(distance: number, velocity: number, sheetHeight: number): boolean {
  "worklet";
  const threshold = Math.min(120, Math.max(64, sheetHeight * 0.25));
  return distance >= threshold || (distance >= 12 && velocity >= 0.65);
}
