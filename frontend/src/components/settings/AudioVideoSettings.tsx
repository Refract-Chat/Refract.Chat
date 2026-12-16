import { useMediaDevices } from "../../hooks/useMediaDevices";
import { AudioSettingsPanel } from "./AudioSettings";
import { VideoSettingsPanel } from "./VideoSettings";

/** Share device discovery between tabs; unmount previews when leaving their tab. */
export function AudioVideoSettings({ tab }: { tab: "audio" | "video" }) {
  const devices = useMediaDevices();
  return tab === "audio" ? (
    <section aria-label="Audio settings">
      <AudioSettingsPanel devices={devices} />
    </section>
  ) : (
    <section aria-label="Video settings">
      <VideoSettingsPanel devices={devices} />
    </section>
  );
}
