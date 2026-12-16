import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { BeamCompanion } from "../../src/components/beam/BeamCompanion";
import type { BeamWeather, BeamMood } from "@refract-chat/sdk";
import { useBeamWeatherState } from "../../src/components/beam/useBeamWeather";
import { BeamScene } from "../../src/components/beam/BeamScene";
import { BeamSidebar } from "../../src/components/beam/BeamSidebar";
import { BeamSettings } from "../../src/components/beam/BeamSettings";
import { PreferencesProvider } from "../../src/contexts/PreferencesContext";
import "./styles.css";

function Harness() {
  const [enabled, setEnabled] = useState(true);
  const [active, setActive] = useState(true);
  const [paused, setPaused] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [mounted, setMounted] = useState(true);
  const [weather, setWeather] = useState<BeamWeather>();
  const [locationId, setLocationId] = useState<number>();
  const [memberCount, setMemberCount] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [isVoice, setIsVoice] = useState(true);
  const params = new URLSearchParams(location.search);
  const live = useBeamWeatherState(params.has("weather") && !params.has("sidebar") && enabled && active, locationId);
  const liveWeather = live.weather;
  Object.assign(window, {
    beamTest: {
      setEnabled,
      setActive,
      setPaused,
      setDialog,
      setMounted,
      setWeather,
      setLocationId,
      setMemberCount,
      setSidebarOpen,
      setIsVoice,
    },
  });
  if (params.has("settings")) {
    return (
      <main style={{ maxWidth: 700, padding: 30 }}>
        <PreferencesProvider>
          <BeamSettings />
        </PreferencesProvider>
      </main>
    );
  }
  if (params.has("scenes")) {
    const samples = [
      ["Hello from Beam", true, 3, false, 22, 3],
      ["Sunshine", true, 0, false, 24, 4],
      ["Wind and rain", true, 63, false, 16, 32],
      ["Thunder and hail", false, 99, false, 14, 31],
      ["A passing gust", true, 3, false, 22, 32],
      ["Summer heat", true, 0, false, 38, 4],
      ["Snow flurries", true, 73, false, -2, 30],
      ["Drifting with Pepper", true, 3, true, 20, 4],
      ["Picnic with Pepper", true, 0, true, 22, 4],
      ["Flying the kite", true, 3, true, 22, 30],
      ["Taking shelter", true, 66, true, 0, 35],
      ["Watching the stars", false, 0, true, 18, 3],
      ["Bedtime story", false, 3, true, 18, 4],
      ["Storm outside", false, 95, true, 12, 35],
      ["Freezing fog", true, 48, false, -1, 4],
    ] as const;
    return (
      <main
        style={{
          background: "#111c2d",
          color: "#edf4ff",
          height: "100vh",
          padding: 18,
          display: "grid",
          gridTemplateColumns: "repeat(5, 1fr)",
          gap: 10,
        }}>
        {samples.map(([name, isDay, weatherCode, compact, temperatureC, windKmh]) => (
          <figure
            key={name}
            style={{
              margin: 0,
              background: "#1c293a",
              borderRadius: 14,
              display: "grid",
              placeItems: "center",
              alignContent: "center",
              gap: 12,
            }}>
            <BeamScene
              compact={compact}
              weather={{
                location: "Perth",
                observedAt: Date.now(),
                temperatureC,
                windKmh,
                gustKmh: 4,
                precipitationMm: 0,
                weatherCode,
                isDay,
              }}
            />
            <figcaption style={{ font: "600 16px system-ui" }}>{name}</figcaption>
          </figure>
        ))}
      </main>
    );
  }
  if (params.has("gallery")) {
    return (
      <main
        style={{
          background: "#1c293a",
          color: "white",
          minHeight: "100vh",
          display: "grid",
          gridTemplateColumns: "repeat(3, 220px)",
          gap: 18,
          justifyContent: "center",
          alignContent: "center",
        }}>
        {(["greeting", "idle", "sunny", "rainy", "stormy", "windy", "hot", "cold"] as BeamMood[]).map((state) => (
          <figure key={state} style={{ margin: 0, textAlign: "center" }}>
            <BeamScene state={state} />
            <figcaption style={{ font: "600 16px system-ui", textTransform: "capitalize" }}>{state}</figcaption>
          </figure>
        ))}
      </main>
    );
  }
  return (
    <main
      data-beam-channel={isVoice ? "voice" : "text"}
      style={{ position: "relative", background: "#1c293a", color: "white", height: "100vh" }}>
      <input aria-label="Message" />
      <button>Focus target</button>
      {dialog && (
        <div role="dialog" aria-label="Blocking dialog">
          Settings
        </div>
      )}
      <aside
        style={{
          marginLeft: "auto",
          width: sidebarOpen ? 240 : 0,
          overflow: sidebarOpen ? "hidden" : "visible",
          pointerEvents: sidebarOpen ? "auto" : "none",
          height: "calc(100vh - 100px)",
          display: "flex",
          flexDirection: "column",
        }}>
        <div
          data-beam-member-list
          inert={!sidebarOpen}
          style={{ flex: 1, minHeight: 0, overflowY: "auto", visibility: sidebarOpen ? "visible" : "hidden" }}>
          {Array.from({ length: memberCount }, (_, i) => (
            <div key={i} style={{ height: 30 }}>
              Member {i + 1}
            </div>
          ))}
        </div>
        {mounted &&
          (params.has("sidebar") ? (
            <PreferencesProvider>
              <BeamSidebar open={sidebarOpen} isVoice={isVoice} />
            </PreferencesProvider>
          ) : (
            <BeamCompanion
              enabled={enabled}
              active={active}
              floating={!sidebarOpen}
              paused={paused}
              weather={params.has("weather") ? liveWeather : weather}
              waitingForWeather={params.has("weather") && !live.checked}
              temperatureUnit={params.has("fahrenheit") ? "fahrenheit" : "celsius"}
            />
          ))}
      </aside>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Harness />);
