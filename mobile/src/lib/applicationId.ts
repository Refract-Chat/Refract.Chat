import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";

/**
 * The installed app's Android package or iOS bundle id, read from the native binary. Constants.expoConfig is the JS
 * config, which Metro (`expo start`) and OTA updates evaluate without the build's APP_VARIANT, so a develop build would
 * claim the release id and FCM would reject its pushes. expo-application is linked through expo-notifications; the
 * config is only a fallback for a binary without it.
 */
const native = requireOptionalNativeModule<{
  applicationId?: string | null;
  nativeApplicationVersion?: string | null;
}>("ExpoApplication");

export const applicationId: string | null =
  native?.applicationId ||
  (Platform.OS === "ios" ? Constants.expoConfig?.ios?.bundleIdentifier : Constants.expoConfig?.android?.package) ||
  null;

/** The installed build's version. Constants.expoConfig.version is the running JavaScript's: an update's, once one runs. */
export const installedVersion: string | null = native?.nativeApplicationVersion || null;
