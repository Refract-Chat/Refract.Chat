import { requireOptionalNativeModule } from "expo";
import { ActionSheetIOS, Linking, Platform } from "react-native";
import type { SharedMapLocation } from "@refract-chat/sdk";
import { openExternalUrl } from "./links";

interface MapAppsModule {
  open(latitude: number, longitude: number): Promise<boolean>;
}

/** Open the shared pin, never the (possibly offset) center of its preview. */
export async function openLocationInMaps(location: SharedMapLocation): Promise<void> {
  const { latitude, longitude } = location.marker;
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    throw new Error("Invalid map coordinates.");
  }
  const coordinates = `${latitude},${longitude}`;
  if (Platform.OS === "android") {
    const native = requireOptionalNativeModule<MapAppsModule>("RefractMapApps");
    if (native) {
      if (await native.open(latitude, longitude)) return;
    } else {
      // Older native builds still hand the pin to a map app. A rebuilt app
      // explicitly shows the chooser even when a default app has been set.
      try {
        await Linking.openURL(`geo:0,0?q=${coordinates}`);
        return;
      } catch {
        // No geo handler: the shared web map remains available.
      }
    }
    await openExternalUrl(location.url);
    return;
  }

  if (Platform.OS !== "ios") {
    await openExternalUrl(location.url);
    return;
  }

  // iOS has no generic maps chooser. Query only supported URL schemes,
  // declared in LSApplicationQueriesSchemes, and offer apps that are installed.
  const candidates = [
    { name: "Apple Maps", url: `maps://?ll=${coordinates}&q=Shared%20location` },
    { name: "Google Maps", url: `comgooglemaps://?q=${coordinates}` },
    { name: "Waze", url: `waze://?ll=${coordinates}&z=16` },
  ];
  const available = await Promise.all(candidates.map((app) => Linking.canOpenURL(app.url).catch(() => false)));
  const apps = candidates.filter((_app, index) => available[index]);
  const options = [...apps.map((app) => app.name), "OpenStreetMap (web)", "Cancel"];
  await new Promise<void>((resolve, reject) => {
    ActionSheetIOS.showActionSheetWithOptions(
      { title: "Open location in", options, cancelButtonIndex: options.length - 1 },
      (index) => {
        if (index === options.length - 1) {
          resolve();
          return;
        }
        const app = apps[index];
        const opened = app ? Linking.openURL(app.url) : openExternalUrl(location.url);
        void opened.then(() => resolve(), reject);
      },
    );
  });
}
