import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useState } from "react";
import { ChannelHeader } from "../../src/components/ChannelHeader";
import { CallStage } from "../../src/components/stage/CallStage.tsx?streamFocusRegression";
import { FloatingStreamPlayer } from "../../src/components/FloatingStreamPlayer.tsx?streamFocusRegression";
import { control, useFixtureState } from "./stream-focus-contexts";
import { watchedStream } from "../../src/lib/floatingPlayer";
import "./styles.css";

Object.assign(window, { streamFocusTest: { ...control, watched: watchedStream.get } });
function Fixture() {
  const state = useFixtureState();
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null);
  return (
    <main className="flex h-screen flex-col">
      {state.onCallPage ? (
        <>
          <ChannelHeader name="Voice channel">
            <div ref={setHeaderActions} data-call-header-actions />
          </ChannelHeader>
          <CallStage channelName="Voice channel" compact={state.compact} headerActions={headerActions} />
        </>
      ) : (
        <p className="min-h-0 flex-1">Another channel</p>
      )}
      <FloatingStreamPlayer />
      <output data-testid="state">{JSON.stringify(state)}</output>
    </main>
  );
}

const root = createRoot(document.getElementById("root")!);
flushSync(() => root.render(<Fixture />));
