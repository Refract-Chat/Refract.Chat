import { useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { CallStage } from "../../src/components/stage/CallStage.tsx?streamFocusRegression";
import { FloatingStreamPlayer } from "../../src/components/FloatingStreamPlayer.tsx?streamFocusRegression";
import {
  callBarAnchor,
  localStreamPictureInPicture,
  streamPictureInPicture,
  watchedStream,
} from "../../src/lib/floatingPlayer";
import { control, useFixtureState } from "./stream-focus-contexts";
import "./styles.css";

const parameters = new URLSearchParams(location.search);
if (!parameters.has("multi")) control.only([parameters.has("host") ? "local" : "target"]);

Object.assign(window, {
  modernPipTest: {
    ...control,
    removeAnchor: () => callBarAnchor.setRect(null),
    rememberAnotherStream: () =>
      watchedStream.set({ identity: "first", channelId: 11, trackSid: "first-sid-screen_share" }),
    restoreAnchor: () => {
      const { left, top, width, height } = document.querySelector('[data-testid="call-bar"]')!.getBoundingClientRect();
      callBarAnchor.setRect({ left, top, width, height });
    },
    snapshot: () => ({
      ...control.snapshot(),
      pip: streamPictureInPicture.get(),
      localPip: localStreamPictureInPicture.get(),
      watched: watchedStream.get(),
    }),
  },
});
function Fixture() {
  const state = useFixtureState();
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (parameters.has("withoutAnchor")) return;
    const measure = () => {
      const { left, top, width, height } = bar.current!.getBoundingClientRect();
      callBarAnchor.setRect({ left, top, width, height });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      callBarAnchor.setRect(null);
      window.removeEventListener("resize", measure);
    };
  }, []);
  return (
    <main className="flex h-screen flex-col p-6 pb-24">
      {state.onCallPage ? <CallStage channelName="Voice channel" /> : <p>Another page</p>}
      <div
        ref={bar}
        data-testid="call-bar"
        style={{ width: 352, height: 54 }}
        className="fixed bottom-4 left-4 rounded border border-white/40">
        Persistent call bar
      </div>
      <FloatingStreamPlayer />
      <output data-testid="state">{JSON.stringify(state)}</output>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
