import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";

import { copyImage, saveImage, SaveUnavailable, shareImage, type ViewedImage } from "../lib/imageActions";

export type ImageAction = "save" | "copy" | "share";

/** what to say once it is done; sharing says nothing, as the system's sheet was the answer */
export const IMAGE_ACTION_DONE: Record<Exclude<ImageAction, "share">, { title: string; description: string }> = {
  save: { title: "Saved to your photos", description: "The picture is in this phone's photo library." },
  copy: { title: "Picture copied", description: "Paste it into a message or another app." },
};

const FAILED: Record<ImageAction, string> = {
  save: "Couldn't save that picture",
  copy: "Couldn't copy that picture",
  share: "Couldn't share that picture",
};

/**
 * Save, copy or share a picture, one at a time, saying how it went: `onDone`
 * when it was saved or copied, and an alert when it could not be done. The
 * picture may be given as a promise of one, for a picture not fetched yet.
 */
export function useImageActions(onDone?: (action: Exclude<ImageAction, "share">) => void) {
  const [busy, setBusy] = useState<ImageAction | null>(null);
  const running = useRef(false);
  const alive = useRef(true);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = useCallback(async (action: ImageAction, image: ViewedImage | (() => Promise<ViewedImage>)) => {
    if (running.current) return;
    running.current = true;
    setBusy(action);
    try {
      const picture = typeof image === "function" ? await image() : image;
      if (action === "share") await shareImage(picture);
      else {
        await (action === "save" ? saveImage(picture) : copyImage(picture));
        if (alive.current) onDoneRef.current?.(action);
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : undefined;
      if (caught instanceof SaveUnavailable) {
        // an app from before saving was added: the share sheet can still put it somewhere
        Alert.alert(FAILED.save, message, [
          { text: "Cancel", style: "cancel" },
          { text: "Share instead", onPress: () => void run("share", image) },
        ]);
      } else Alert.alert(FAILED[action], message);
    } finally {
      running.current = false;
      if (alive.current) setBusy(null);
    }
  }, []);

  return { run, busy };
}
