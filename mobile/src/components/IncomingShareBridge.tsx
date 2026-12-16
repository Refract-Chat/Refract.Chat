import { useEffect } from "react";
import { Alert, AppState } from "react-native";

import { useSession } from "../contexts/SessionContext";
import { incomingShares, readIncomingShare } from "../lib/incomingShare";
import { navigationRef } from "../navigation/ref";

/**
 * Something shared into the app from another app's share sheet: read once the
 * account is signed in and navigation is up (it waits for sign-in otherwise),
 * then the person picks where it goes (ShareTargetScreen). The share opens or
 * brings back the app, so it is looked for at start and on each return.
 */
export function IncomingShareBridge({ ready }: { ready: boolean }) {
  const { status } = useSession();
  const active = ready && status === "signedIn";

  useEffect(() => {
    if (!active) return;
    let reading = false;
    const look = async () => {
      if (reading) return;
      reading = true;
      try {
        const share = await readIncomingShare();
        if (!share) return;
        if (!share.text && share.files.length === 0) {
          Alert.alert("Couldn't share that", "What was shared couldn't be read. Try sharing it again.");
          return;
        }
        incomingShares.receive(share);
        if (!navigationRef.isReady()) return;
        const current = navigationRef.getCurrentRoute()?.name;
        if (current !== "ShareTarget") navigationRef.navigate("ShareTarget");
      } catch (caught) {
        console.warn("couldn't read what was shared", caught);
      } finally {
        reading = false;
      }
    };
    void look();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void look();
    });
    return () => subscription.remove();
  }, [active]);

  return null;
}
