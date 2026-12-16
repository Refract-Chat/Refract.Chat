import React, { useEffect, useState } from "react";

import { AppSound, HowlerAudio, SOUND_ASSET_MAP } from "../lib/audio";
import { useInstanceConfig } from "../hooks/useInstanceConfig";
import { useAuth } from "../contexts/AuthContext";

const ALL_SOUNDS = Object.keys(SOUND_ASSET_MAP) as AppSound[];
const ONE_SHOT_SOUNDS = ALL_SOUNDS.filter((sound) => sound !== "call");

function formatSoundLabel(sound: AppSound): string {
  return sound.replace(/([A-Z])/g, " $1").replace(/^./, (value) => value.toUpperCase());
}

export function DevAudioPanel(): React.JSX.Element | null {
  const { developerMode } = useInstanceConfig();
  const { instanceRole, isAuthenticated } = useAuth();
  return developerMode && isAuthenticated && instanceRole === "ADMIN" ? <AudioTestPanel /> : null;
}

function AudioTestPanel(): React.JSX.Element {
  const [testAudio] = useState(() => new HowlerAudio());

  const [isOpen, setIsOpen] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isCallLooping, setIsCallLooping] = useState(false);

  useEffect(() => {
    testAudio.setVolume(volume);
  }, [volume, testAudio]);

  useEffect(() => {
    testAudio.setMuted(isMuted);
  }, [isMuted, testAudio]);

  useEffect(() => {
    return () => {
      testAudio.unload();
    };
  }, [testAudio]);

  const handlePlayOneShot = (sound: AppSound) => {
    testAudio.play(sound, { interrupt: true });
  };

  const handleStartCallLoop = () => {
    testAudio.play("call");
    setIsCallLooping(true);
  };

  const handleStopCallLoop = () => {
    testAudio.stop("call");
    setIsCallLooping(false);
  };

  const handleStopAll = () => {
    testAudio.stop();
    setIsCallLooping(false);
  };

  return (
    <div className="fixed bottom-4 right-4 z-[100] w-72 rounded-xl border border-white/20 bg-black/80 text-white shadow-2xl">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full px-3 py-2 text-left text-xs font-semibold tracking-wide uppercase hover:bg-white/10 transition-colors">
        Audio Test Panel ({isOpen ? "Hide" : "Show"})
      </button>

      {isOpen && (
        <div className="px-3 pb-3 pt-1 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleStartCallLoop}
              className="rounded-md border border-white/20 bg-green-500/20 px-2 py-1.5 text-xs hover:bg-green-500/30 transition-colors">
              Start Call Loop
            </button>
            <button
              type="button"
              onClick={handleStopCallLoop}
              className="rounded-md border border-white/20 bg-red-500/20 px-2 py-1.5 text-xs hover:bg-red-500/30 transition-colors">
              Stop Call Loop
            </button>
          </div>

          <div className="space-y-2">
            {ONE_SHOT_SOUNDS.map((sound) => (
              <button
                key={sound}
                type="button"
                onClick={() => handlePlayOneShot(sound)}
                className="w-full rounded-md border border-white/20 bg-white/5 px-2 py-1.5 text-xs text-left hover:bg-white/15 transition-colors">
                Play {formatSoundLabel(sound)}
              </button>
            ))}
          </div>

          <div className="space-y-1">
            <label className="text-xs text-white/70">Master Volume: {Math.round(volume * 100)}%</label>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(volume * 100)}
              onChange={(event) => setVolume(Number(event.target.value) / 100)}
              className="w-full accent-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setIsMuted((prev) => !prev)}
              className="rounded-md border border-white/20 bg-white/10 px-2 py-1.5 text-xs hover:bg-white/20 transition-colors">
              {isMuted ? "Unmute" : "Mute"}
            </button>
            <button
              type="button"
              onClick={handleStopAll}
              className="rounded-md border border-white/20 bg-white/10 px-2 py-1.5 text-xs hover:bg-white/20 transition-colors">
              Stop All
            </button>
          </div>

          <p className="text-[11px] text-white/50">Call loop is {isCallLooping ? "running" : "stopped"}.</p>
        </div>
      )}
    </div>
  );
}
