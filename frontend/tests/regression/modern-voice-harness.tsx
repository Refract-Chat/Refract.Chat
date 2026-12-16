import { createRoot } from "react-dom/client";
import { api, type IActivitySession } from "@refract-chat/sdk";
import { ChannelCall } from "../../src/components/stage/ChannelCall.tsx?modernVoiceRegression";
import { FloatingCallBar } from "../../src/components/shell/FloatingCallBar.tsx?modernVoiceRegression";
import { ActivityHost } from "../../src/components/activities/ActivityHost.tsx?modernVoiceRegression";
import { activitySessions } from "../../src/lib/activities";
import { callBarAnchor } from "../../src/lib/floatingPlayer";
import { createOrbitLight } from "../../src/components/stage/orbitLight";
import { voicePing } from "../../src/lib/voicePing";
import { control, useFixtureState } from "./modern-voice-contexts";
import "./styles.css";

Object.assign(api.activity, { getSession: async () => ({ session: null }) });
Object.assign(window, {
  modernVoiceTest: {
    ...control,
    anchor: callBarAnchor.get,
    createOrbitLight,
    ping: voicePing.set,
    activity: (session: IActivitySession | null) => activitySessions.set(11, session),
  },
});
function Fixture() {
  const state = useFixtureState();
  return (
    <>
      <main
        className="modern-shell flex h-screen flex-col pb-24"
        data-layout="fusion"
        data-animations={state.animationsEnabled}
        style={
          {
            "--call-bar-bottom": "90px",
            "--primary": "#c2d99c",
            "--card": "#1b2622",
            "--background": "#16211d",
            "--foreground": "#eff2e7",
            "--border": "#364938",
            "--muted-foreground": "#a2b5a9",
          } as React.CSSProperties
        }>
        <ChannelCall channelId={11} channelName="The sofa" />
        <FloatingCallBar />
      </main>
      <ActivityHost />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
