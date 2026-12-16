import { requireOptionalNativeModule } from "expo";
import { MAP_MAX_LATITUDE } from "@refract-chat/sdk";

export const CURRENT_LOCATION_TIMEOUT_MS = 20_000;

export class CurrentLocationError extends Error {
  constructor(
    message: string,
    public readonly canOpenSettings = false,
  ) {
    super(message);
  }
}

/** Read a single foreground fix only after the user chooses current location. */
export async function currentLocation(
  isCurrent: () => boolean,
): Promise<{ latitude: number; longitude: number } | null> {
  if (!isCurrent()) return null;
  if (!requireOptionalNativeModule("ExpoLocation")) {
    throw new CurrentLocationError(
      "Current location needs the latest app version. You can still place a pin manually.",
    );
  }
  // Delay evaluation too: older native builds can still open the manual picker.
  const Location = await import("expo-location");
  if (!isCurrent()) return null;
  try {
    const enabled = await Location.hasServicesEnabledAsync();
    if (!isCurrent()) return null;
    if (!enabled) {
      throw new CurrentLocationError("Turn on Location Services in your device settings, or place a pin manually.");
    }
    const permission = await Location.requestForegroundPermissionsAsync();
    if (!isCurrent()) return null;
    if (!permission.granted) {
      throw new CurrentLocationError(
        "Location access wasn't allowed. You can still drag the map or enter coordinates.",
        !permission.canAskAgain,
      );
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const fix = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () =>
              reject(new CurrentLocationError("Your location is taking too long. Try again or place a pin manually.")),
            CURRENT_LOCATION_TIMEOUT_MS,
          );
        }),
      ]);
      if (!isCurrent()) return null;
      const { latitude, longitude } = fix.coords;
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        Math.abs(latitude) > MAP_MAX_LATITUDE ||
        Math.abs(longitude) > 180
      ) {
        throw new CurrentLocationError(
          "This location couldn't be shown on the map. You can still place a pin manually.",
        );
      }
      return { latitude, longitude };
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  } catch (error) {
    if (!isCurrent()) return null;
    if (error instanceof CurrentLocationError) throw error;
    throw new CurrentLocationError("Couldn't find your location. Try again or place a pin manually.");
  }
}
