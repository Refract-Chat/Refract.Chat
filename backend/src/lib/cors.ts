/** The packaged desktop renderer has its own origin, independent of the instance it connects to. */
const DESKTOP_ORIGIN = "refract://app";

/**
 * Share the same origin policy between the HTTP API and Socket.IO polling.
 * With a wildcardFallback (production), a `*` entry is replaced by that origin.
 */
export function createCorsOptions(configuredOrigins: string, wildcardFallback?: string): { origin: string | string[] } {
  let origins = configuredOrigins
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.includes("*")) {
    // Preserve the explicit development wildcard as a string: an array matches origins literally.
    if (!wildcardFallback) return { origin: "*" };

    console.warn(`CORS_ORIGIN_VALUE: ignoring "*" in production, allowing ${wildcardFallback} instead`);
    origins = [...origins.filter((origin) => origin !== "*"), wildcardFallback];
  }

  return { origin: [...new Set([...origins, DESKTOP_ORIGIN])] };
}
