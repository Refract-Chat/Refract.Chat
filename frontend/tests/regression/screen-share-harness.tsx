import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import type { ScreenSharePickRequest } from "../../src/electron";
import { ScreenSharePickerBridge } from "../../src/components/ScreenSharePickerBridge";
import { desktopShareDraft } from "../../src/lib/screenShare";
import "./styles.css";

let onPick: ((request: ScreenSharePickRequest) => void) | undefined;
let onAnswer: (answer: string) => void = () => {};
let requestId = 0;
let finishDraft: (() => void) | undefined;
const params = new URLSearchParams(location.search);

window.electronAPI = {
  isElectron: true,
  platform: params.get("platform") ?? "win32",
  minimizeWindow() {},
  maximizeWindow() {},
  closeWindow() {},
  onScreenSharePick(callback) {
    onPick = callback;
    return () => {
      onPick = undefined;
    };
  },
  chooseScreenShareSource(requestId, sourceId, audio) {
    onAnswer(JSON.stringify({ requestId, sourceId, audio }));
    finishDraft?.();
  },
};

function Probe() {
  const [answer, setAnswer] = useState("");
  onAnswer = setAnswer;
  return (
    <>
      <button
        onClick={() => {
          finishDraft = desktopShareDraft.begin(
            { quality: "1080p", frameRate: 30, codec: "auto", audioEnabled: !params.has("audio-off") },
            9_000_000,
          );
          onPick?.({
            requestId: ++requestId,
            audio: params.get("system") !== "0" && !params.has("audio-off"),
            sources: [
              {
                id: "screen:1:0",
                name: "Screen 1",
                kind: "screen",
                thumbnail: "",
                icon: null,
                ...(params.has("legacy") ? {} : { audioAppId: null }),
              },
              // a Wayland portal's pick is the only source offered
              ...(params.has("single")
                ? []
                : [
                    {
                      id: "window:25:0",
                      name: "A video - Chrome",
                      kind: "window",
                      thumbnail: "",
                      icon: null,
                      ...(params.has("legacy") ? {} : { audioAppId: "app:chrome" }),
                    },
                    {
                      id: "window:26:0",
                      name: "Unknown app",
                      kind: "window",
                      thumbnail: "",
                      icon: null,
                      ...(params.has("legacy") ? {} : { audioAppId: null }),
                    },
                  ]),
            ],
            // A running browser is offered without starting any media playback.
            apps: params.has("legacy")
              ? undefined
              : params.has("audio-off")
                ? []
                : [{ id: "app:chrome", name: "Google Chrome", icon: null }],
          });
        }}>
        Choose share
      </button>
      <output data-testid="answer">{answer}</output>
      <ScreenSharePickerBridge />
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Probe />);
