import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./beamDock.css";
import { weatherCondition, weatherTemperature } from "./weatherDisplay";
import { BeamScene } from "./BeamScene";
import { useBeamDrag } from "./useBeamDrag";
import { BEAM_WEATHER_MAX_AGE_MS, isFreshBeamWeather, type BeamWeather } from "@refract-chat/sdk";

const FULL_SIZE_MS = 60_000;
const SNOOZE_MS = 30 * 60_000;
// Keep the compact deadline when channels remount the sidebar.
let compactAt = 0;

let snoozeUntil = 0;
const snoozeKey = "refract-beam-snooze";
const compactKey = "refract-beam-compact-at";
function readSnooze() {
  try {
    return Number(sessionStorage.getItem(snoozeKey) ?? sessionStorage.getItem("refract-flick-snooze")) || 0;
  } catch {
    return snoozeUntil;
  }
}

/** Persistent sidebar companion with a short full-size introduction. */
export function BeamCompanion({
  enabled,
  active,
  floating = false,
  paused = false,
  still = false,
  weather,
  waitingForWeather = false,
  temperatureUnit = "celsius",
}: {
  enabled: boolean;
  active: boolean;
  floating?: boolean;
  paused?: boolean;
  still?: boolean;
  weather?: BeamWeather | null;
  waitingForWeather?: boolean;
  temperatureUnit?: "celsius" | "fahrenheit";
}) {
  const dock = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const [floatingHost, setFloatingHost] = useState<Element | null>(null);
  const [now, setNow] = useState(Date.now);
  const [deadline, setDeadline] = useState(() => {
    try {
      return Number(sessionStorage.getItem(compactKey)) || compactAt;
    } catch {
      return compactAt;
    }
  });
  const updateDeadline = (value: number) => {
    compactAt = value;
    setDeadline(value);
    try {
      sessionStorage.setItem(compactKey, String(value));
    } catch {
      /* Session storage is optional. */
    }
  };
  const [snoozedUntil, setSnoozedUntil] = useState(readSnooze);
  const ready = enabled && active && !waitingForWeather;
  const visible = ready && now >= snoozedUntil;
  const drag = useBeamDrag(dock, floating && visible, floatingHost);

  useLayoutEffect(() => {
    // Modern shells reserve space below the channel for navigation. Render at
    // the shell edge so the channel's clipping cannot lift or hide Beam.
    setFloatingHost(floating ? (anchor.current?.closest(".modern-shell") ?? null) : null);
  }, [floating]);

  useEffect(() => {
    const showNewCity = () => {
      updateDeadline(0);
      snoozeUntil = 0;
      try {
        sessionStorage.removeItem(snoozeKey);
      } catch {
        /* Storage may be unavailable. */
      }
      setSnoozedUntil(0);
      setNow(Date.now());
    };
    window.addEventListener("beam-city-changed", showNewCity);
    return () => window.removeEventListener("beam-city-changed", showNewCity);
  }, []);

  useLayoutEffect(() => {
    if (visible && !deadline) updateDeadline(Date.now() + FULL_SIZE_MS);
  }, [visible, deadline]);

  useEffect(() => {
    if (!ready) return;
    const nextChange = visible ? deadline : snoozedUntil;
    if (!nextChange) return;
    if (nextChange <= Date.now()) {
      if (now < nextChange) setNow(Date.now());
      return;
    }
    const timer = setTimeout(() => setNow(Date.now()), nextChange - Date.now());
    return () => clearTimeout(timer);
  }, [ready, visible, snoozedUntil, now, deadline]);

  const dismiss = () => {
    updateDeadline(0);
    snoozeUntil = Date.now() + SNOOZE_MS;
    try {
      sessionStorage.setItem(snoozeKey, String(snoozeUntil));
    } catch {
      /* Storage may be unavailable. */
    }
    setSnoozedUntil(snoozeUntil);
    setNow(Date.now());
  };
  const compact = deadline > 0 && Date.now() >= deadline;

  const observedAt = weather?.observedAt;
  useEffect(() => {
    if (!visible || observedAt == null) return;
    const remaining = observedAt + BEAM_WEATHER_MAX_AGE_MS + 1 - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), remaining);
    return () => clearTimeout(timer);
  }, [visible, observedAt]);
  const fresh = isFreshBeamWeather(weather);
  const temperature = fresh ? weatherTemperature(weather.temperatureC, temperatureUnit) : null;
  const weatherLabel = fresh ? `${weather.location} · ${temperature} · ${weatherCondition(weather)}` : undefined;
  const content = visible ? (
    <div
      ref={dock}
      className="beam-dock"
      data-floating={floating}
      data-compact={compact}
      data-still={still || paused}
      data-dragging={drag.dragging}
      style={drag.style}
      {...drag.handlers}>
      <BeamScene
        weather={weather}
        weatherLabel={weatherLabel}
        compact={compact}
        still={still || paused}
        onDismiss={dismiss}
        movable={floating}
      />
      <div className="beam-weather-card" aria-label="Beam weather">
        {fresh ? (
          <>
            {!compact && (
              <div className="beam-weather-copy">
                <span className="beam-weather-city" title={weather.location}>
                  {weather.location}
                </span>
                <span className="beam-weather-condition">{weatherCondition(weather)}</span>
              </div>
            )}
            <span className="beam-weather-temperature">{temperature}</span>
          </>
        ) : !compact ? (
          <span className="beam-weather-condition">Weather temporarily unavailable</span>
        ) : null}
      </div>
    </div>
  ) : null;
  return (
    <>
      <span ref={anchor} hidden />
      {floating && floatingHost ? createPortal(content, floatingHost) : content}
    </>
  );
}
