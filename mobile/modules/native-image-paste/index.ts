import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

export interface NativeImagePasteEvent {
  reactTag: number;
  files?: { uri: string; name: string; mimeType: string }[];
  error?: string;
}

interface NativeImagePasteModule {
  bind(reactTag: number): Promise<void>;
  unbind(reactTag: number): Promise<void>;
  addListener(eventName: "onPaste", listener: (event: NativeImagePasteEvent) => void): { remove(): void };
}

// Existing native builds keep the explicit clipboard control until rebuilt.
const native =
  Platform.OS === "ios" ? requireOptionalNativeModule<NativeImagePasteModule>("RefractNativeImagePaste") : null;

export const hasNativeImagePaste = native !== null;

export async function bindNativeImagePaste(reactTag: number): Promise<void> {
  await native?.bind(reactTag);
}

export async function unbindNativeImagePaste(reactTag: number): Promise<void> {
  await native?.unbind(reactTag);
}

export function addNativeImagePasteListener(listener: (event: NativeImagePasteEvent) => void) {
  return native?.addListener("onPaste", listener);
}
